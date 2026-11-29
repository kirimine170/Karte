"""Run the synthetic Karte evaluation with Qdrant local mode and CPU embeddings."""

import argparse
from contextlib import closing
from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import NAMESPACE_URL, uuid5

from fastembed import TextEmbedding
from pypdf import PdfReader
from qdrant_client import QdrantClient, models


ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "internal/rageval/fixtures/karte-context-v1.json"
PDF = "examples/crazy-wall/assets/warehouse-survey.pdf"
MODEL = "sentence-transformers/all-MiniLM-L6-v2"
COLLECTION = "karte_synthetic"


@dataclass(frozen=True)
class Source:
    doc_id: str
    project: str
    title: str
    sensitivity: str
    tag: str
    text: str
    path: str
    sha256: str
    page: int | None = None

    def payload(self):
        return {
            "doc_id": self.doc_id, "project": self.project,
            "sensitivity": self.sensitivity, "tag": self.tag,
            "path": self.path, "sha256": self.sha256, "page": self.page,
        }


def markdown_sources(dataset):
    for document in dataset["documents"]:
        doc_id = document["id"]
        body = document["body"] + "\n\nSynthetic evaluation fixture.\n"
        canonical = (
            f'---\ntitle: {json.dumps(document["title"], ensure_ascii=False)}\n'
            f'doc_id: {json.dumps(doc_id, ensure_ascii=False)}\nproject: {document["project"]}\n'
            f'kind: note\nsensitivity: {document["sensitivity"]}\ntags: [{document["tag"]}]\n---\n{body}'
        )
        yield Source(
            doc_id, document["project"], document["title"], document["sensitivity"], document["tag"],
            body, f"content/{doc_id}.md", sha256(canonical.encode("utf-8")).hexdigest(),
        )


def pdf_sources():
    raw = (ROOT / PDF).read_bytes()
    digest = sha256(raw).hexdigest()
    for page_no, page in enumerate(PdfReader(BytesIO(raw)).pages, 1):
        text = page.extract_text().strip()
        if not text:
            raise ValueError(f"synthetic PDF page {page_no} has no extractable text")
        yield Source(
            f"eval-warehouse-survey-p{page_no}", "pdf", "Warehouse survey", "internal", "evaluation",
            text, PDF, digest, page_no,
        )


def build_index(client, embedder, sources):
    texts = [f"{source.title}\n{source.text}" for source in sources]
    vectors = [vector.tolist() for vector in embedder.embed(texts)]
    client.create_collection(
        COLLECTION, vectors_config=models.VectorParams(size=len(vectors[0]), distance=models.Distance.COSINE),
    )
    client.upsert(COLLECTION, [
        models.PointStruct(id=str(uuid5(NAMESPACE_URL, source.doc_id)), vector=vector, payload=source.payload())
        for source, vector in zip(sources, vectors, strict=True)
    ])


def search(client, embedder, sources, project, query, top_k):
    scope = models.Filter(
        must=[
            models.FieldCondition(key="project", match=models.MatchValue(value=project)),
            models.FieldCondition(key="sensitivity", match=models.MatchValue(value="internal")),
        ],
        must_not=[models.FieldCondition(key="tag", match=models.MatchValue(value="private"))],
    )
    vector = next(iter(embedder.query_embed(query))).tolist()
    hits = client.query_points(
        COLLECTION, query=vector, query_filter=scope, limit=top_k, with_payload=True,
    ).points
    results = []
    permission_passed = provenance_passed = True
    for hit in hits:
        source = sources.get((hit.payload or {}).get("doc_id"))
        if not source or source.project != project or source.sensitivity != "internal" or source.tag == "private":
            permission_passed = False
            continue
        if hit.id != str(uuid5(NAMESPACE_URL, source.doc_id)) or hit.payload != source.payload():
            provenance_passed = False
            continue
        results.append({
            **source.payload(), "title": source.title, "snippet": source.text.strip(), "score": hit.score,
        })
    return results, permission_passed, provenance_passed


def evaluate(client, embedder, source_index, fixture, args):
    _, permission, provenance = search(client, embedder, source_index, args.project, "synthetic", 20)
    outcomes = []
    for case in fixture["cases"]:
        if case["project"] != args.project:
            continue
        hits, allowed, cited = search(client, embedder, source_index, args.project, case["query"], args.top_k)
        rank = next((rank for rank, hit in enumerate(hits, 1) if hit["doc_id"] == case["expected"]), 0)
        outcome = {
            "id": case["id"], "query": case["query"], "expected_doc_id": case["expected"],
            "rank": rank, "permission_passed": permission and allowed,
            "provenance_passed": provenance and cited, "results": hits,
        }
        if args.with_answer and hits:
            best = hits[0]
            outcome["answer"] = {
                "text": best["snippet"], "source_doc_id": best["doc_id"],
                "verified": cited and rank == 1 and case["answer"] in best["snippet"],
            }
        outcomes.append(outcome)
    count = len(outcomes)
    hit_rate = sum(case["rank"] > 0 for case in outcomes) / count
    permission = all(case["permission_passed"] for case in outcomes)
    provenance = all(case["provenance_passed"] for case in outcomes)
    answers = not args.with_answer or all(case.get("answer", {}).get("verified", False) for case in outcomes)
    return {
        "dataset": fixture["dataset"], "project": args.project, "top_k": args.top_k,
        "with_answer": args.with_answer, "provider": "qdrant-local-fastembed", "model": MODEL,
        "case_count": count, "hit_rate": hit_rate,
        "mrr": sum(1 / case["rank"] for case in outcomes if case["rank"]) / count,
        "permission_passed": permission, "provenance_passed": provenance,
        "passed": hit_rate == 1 and permission and provenance and answers, "cases": outcomes,
    }


def main():
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path, required=True, help="FastEmbed model cache")
    parser.add_argument("--reindex", action="store_true", help="rebuild the temporary index after reopening it")
    parser.add_argument("--top-k", type=int, choices=range(1, 21), default=5, metavar="1..20")
    commands = parser.add_subparsers(dest="command", required=True)
    eval_parser = commands.add_parser("eval", help="evaluate the shared lexical dataset")
    eval_parser.add_argument("--project", choices=fixture["projects"], required=True)
    eval_parser.add_argument("--with-answer", action="store_true")
    pdf_parser = commands.add_parser("pdf", help="query the bundled synthetic survey PDF")
    pdf_parser.add_argument("query")
    args = parser.parse_args()

    sources = list(markdown_sources(fixture) if args.command == "eval" else pdf_sources())
    source_index = {source.doc_id: source for source in sources}
    embedder = TextEmbedding(
        model_name=MODEL, cache_dir=str(args.cache_dir), threads=2, providers=["CPUExecutionProvider"],
    )
    with TemporaryDirectory(prefix="karte-rag-poc-") as directory:
        storage = Path(directory) / "initial"
        if args.reindex:
            with closing(QdrantClient(path=str(storage))) as previous:
                build_index(previous, embedder, sources)
            with closing(QdrantClient(path=str(storage))) as previous:
                if previous.count(COLLECTION).count != len(sources):
                    raise RuntimeError("the original index did not reopen intact")
            storage = storage.with_name("rebuilt")
        with closing(QdrantClient(path=str(storage))) as client:
            build_index(client, embedder, sources)
            if args.command == "eval":
                result = evaluate(client, embedder, source_index, fixture, args)
            else:
                hits, permission, provenance = search(client, embedder, source_index, "pdf", args.query, args.top_k)
                result = {
                    "model": MODEL, "query": args.query, "results": hits,
                    "permission_passed": permission, "provenance_passed": provenance,
                    "passed": bool(hits) and permission and provenance,
                }
    print(json.dumps(result, ensure_ascii=True, indent=2))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
