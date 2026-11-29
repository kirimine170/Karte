from argparse import Namespace
from contextlib import closing
from dataclasses import replace
from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest

import numpy as np
from qdrant_client import QdrantClient

from scripts import rag_poc


class TokenVectors:
    def __init__(self, sources):
        self.terms = sorted({
            word for source in sources for word in re.findall(r"\w+", source.text.lower())
        })

    def embed(self, texts):
        for text in texts:
            words = set(re.findall(r"\w+", text.lower()))
            yield np.array([word in words for word in self.terms], dtype=float)

    def query_embed(self, query):
        return self.embed([query])


class RagPoCTest(unittest.TestCase):
    def test_shared_dataset_obeys_project_sensitivity_and_tag(self):
        fixture = json.loads(rag_poc.FIXTURE.read_text(encoding="utf-8"))
        sources = list(rag_poc.markdown_sources(fixture))
        source_index = {source.doc_id: source for source in sources}
        embedder = TokenVectors(sources)
        with closing(QdrantClient(":memory:")) as client:
            rag_poc.build_index(client, embedder, sources)
            for project in fixture["projects"]:
                with self.subTest(project=project):
                    result = rag_poc.evaluate(
                        client, embedder, source_index, fixture,
                        Namespace(project=project, top_k=2, with_answer=True),
                    )
                    self.assertTrue(result["passed"], result)
                    self.assertEqual(result["case_count"], 2)
                    self.assertEqual(result["mrr"], 1)
                    for case in result["cases"]:
                        self.assertTrue(case["answer"]["verified"])
                        self.assertEqual(len(case["results"]), 2)
                        self.assertTrue(all(hit["project"] == project for hit in case["results"]))

    def test_rebuild_replaces_pdf_index_and_preserves_original_page_citation(self):
        sources = list(rag_poc.pdf_sources())
        source_index = {source.doc_id: source for source in sources}
        embedder = TokenVectors(sources)
        query = "deliveries visitors east entrance"
        with TemporaryDirectory() as directory:
            initial = str(Path(directory) / "initial")
            prior_revision = replace(sources[0], sha256="0" * 64)
            with closing(QdrantClient(path=initial)) as client:
                rag_poc.build_index(client, embedder, [prior_revision])
            with closing(QdrantClient(path=initial)) as client:
                self.assertEqual(client.count(rag_poc.COLLECTION).count, 1)
                hits, permission, provenance = rag_poc.search(
                    client, embedder, source_index, "pdf", query, 2,
                )
                self.assertEqual(hits, [])
                self.assertTrue(permission)
                self.assertFalse(provenance)
            rebuilt = str(Path(directory) / "rebuilt")
            with closing(QdrantClient(path=rebuilt)) as client:
                rag_poc.build_index(client, embedder, sources)
                hits, permission, provenance = rag_poc.search(
                    client, embedder, source_index, "pdf", query, 2,
                )
                self.assertTrue(permission and provenance)
                self.assertEqual([hit["page"] for hit in hits], [1, 2])
                self.assertEqual(hits[0]["path"], rag_poc.PDF)
                expected_hash = sha256((rag_poc.ROOT / rag_poc.PDF).read_bytes()).hexdigest()
                self.assertEqual(hits[0]["sha256"], expected_hash)
                self.assertIn("Deliveries and visitors use the east entrance.", hits[0]["snippet"])


if __name__ == "__main__":
    unittest.main()
