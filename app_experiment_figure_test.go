package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	karterenderer "github.com/kirimine170/KarteRenderer"
	"github.com/stretchr/testify/require"
	"golang.org/x/image/font"
	"golang.org/x/image/font/basicfont"
	"golang.org/x/image/math/fixed"

	"karte/internal/ephyoutbox"
)

func experimentScreenshot(t *testing.T, lines ...string) []byte {
	t.Helper()
	canvas := image.NewRGBA(image.Rect(0, 0, 480, 100))
	draw.Draw(canvas, canvas.Bounds(), image.NewUniform(color.RGBA{R: 234, G: 243, B: 250, A: 255}), image.Point{}, draw.Src)
	label := font.Drawer{Dst: canvas, Src: image.Black, Face: basicfont.Face7x13}
	for i, line := range lines {
		label.Dot = fixed.P(16, 24+i*22)
		label.DrawString(line)
	}
	var raw bytes.Buffer
	require.NoError(t, png.Encode(&raw, canvas))
	return raw.Bytes()
}

func TestExperimentReportFiguresRoundTrip(t *testing.T) {
	app, root := newEphyTestApp(t)
	require.NoError(t, app.initializeGitRepository())
	analysis := experimentScreenshot(t, "Analysis dashboard", "Scores: 36, 42, 48")
	result := experimentScreenshot(t, "Result dashboard", "Mean: 42", "Verification: pending")
	payload := map[string][]byte{"screen/analysis.bin": analysis, "screen/result.png": result}
	record := ephyoutbox.ExperimentRecord{
		SchemaVersion: "0.1", CandidateID: "synthetic-figures", ExperimentID: "synthetic-scores",
		RunID: "run-1", AttemptID: "attempt-1", TargetCommit: "unacquired", PatchSHA256: "unacquired",
		Environment: "synthetic dashboard", Model: "fixture", Checker: "fixture",
		Observations: []string{"Three scores were recorded."}, Interpretation: "The mean is 42.",
		HaltReason: "Verification is pending.", Verification: "unverified", State: "experiment",
		Project: "ephy", Title: "Synthetic experiment", ReportedAt: "2026-10-01T00:00:00Z",
		Evidence: []ephyoutbox.ExperimentEvidence{
			{LogicalRef: "screen/analysis.bin", SHA256: ephyoutbox.SHA256Bytes(analysis), Figure: &ephyoutbox.ExperimentFigure{
				Caption: "Analysis state: scores 36, 42, and 48.", Source: "Synthetic dashboard", Alt: "Three scores in a list",
				Capture: "Captured before verification",
			}},
			{LogicalRef: "screen/result.png", SHA256: ephyoutbox.SHA256Bytes(result), Figure: &ephyoutbox.ExperimentFigure{
				Caption: "Result: mean 42, verification pending.", Source: "Synthetic dashboard", Alt: "Mean and verification status",
			}},
		},
	}
	publisher, err := ephyoutbox.NewExperimentPublisher(root)
	require.NoError(t, err)
	defer publisher.Close()

	t.Run("invalid supplied image", func(t *testing.T) {
		_, err := publisher.Publish(record, nil)
		require.ErrorContains(t, err, "screen/analysis.bin: screenshot is missing")
		_, err = ephyoutbox.RenderExperimentReport(&record)
		require.ErrorContains(t, err, "screenshot is missing")
		for _, invalid := range [][]byte{[]byte("not an image"), analysis[:len(analysis)/2], result} {
			_, err := publisher.Publish(record, map[string][]byte{"screen/analysis.bin": invalid, "screen/result.png": result})
			require.ErrorContains(t, err, "figure screen/analysis.bin")
			require.NoDirExists(t, filepath.Join(root, ".mdsys", "ephy", "experiments", record.CandidateID))
		}
	})

	proposal, err := publisher.Publish(record, payload)
	require.NoError(t, err)
	rawProposal, err := json.Marshal(proposal)
	require.NoError(t, err)
	writePendingPayload(t, root, rawProposal)

	inbox, err := app.ListEphyProposals()
	require.NoError(t, err)
	require.Len(t, inbox.Proposals, 1)
	review := inbox.Proposals[0]
	docPath := review.ResolvedRelativePath
	body := strings.Replace(proposal.ProposedBody, "Result: mean", "Reviewed result: mean", 1)

	firstAsset := filepath.Join(root, filepath.Dir(docPath), proposal.SourceRefs[0].FigurePath(review.ResolvedDocID))
	require.NoFileExists(t, firstAsset)
	managed := filepath.Join(root, ".mdsys", "ephy", "experiments", record.CandidateID, "screen", "analysis.bin")
	require.NoError(t, os.Remove(managed))
	_, err = app.AcceptEphyProposal(record.CandidateID, nil, body)
	require.ErrorContains(t, err, "evidence file missing")
	require.NoFileExists(t, filepath.Join(root, docPath))
	require.NoFileExists(t, firstAsset)
	require.NoError(t, os.WriteFile(managed, analysis, 0600))

	receipt, err := app.AcceptEphyProposal(record.CandidateID, nil, body)
	require.NoError(t, err)
	require.Equal(t, "accepted", receipt.Result)
	require.Equal(t, docPath, *receipt.RelativePath)
	head, err := app.vcs.Repository().Head()
	require.NoError(t, err)
	commit, err := app.vcs.Repository().CommitObject(head.Hash())
	require.NoError(t, err)
	committed, err := commit.File(docPath)
	require.NoError(t, err)
	committedText, err := committed.Contents()
	require.NoError(t, err)
	require.Contains(t, committedText, "Reviewed result: mean")
	for _, ref := range proposal.SourceRefs {
		asset := filepath.ToSlash(filepath.Join(filepath.Dir(docPath), ref.FigurePath(*receipt.DocID)))
		file, err := commit.File(asset)
		require.NoError(t, err)
		original, err := file.Contents()
		require.NoError(t, err)
		require.Equal(t, ref.SHA256, ephyoutbox.SHA256Bytes([]byte(original)))
	}
	loaded, err := app.LoadFile(docPath)
	require.NoError(t, err)
	require.NoError(t, app.SaveFile(docPath, loaded+"\nEditor note.\n"))
	reopened, err := app.LoadFile(docPath)
	require.NoError(t, err)
	require.Contains(t, reopened, "Editor note.")
	unsaved := strings.Replace(reopened, "Reviewed result:", "Unsaved result:", 1)
	rendered, err := app.PreviewMarkdownForPath(docPath, unsaved)
	require.NoError(t, err)
	require.Contains(t, rendered, "Unsaved result:")
	require.Contains(t, reopened, "- Verification: unverified")
	require.Contains(t, reopened, "experiment_figures:")
	for _, ref := range proposal.SourceRefs {
		asset := ref.FigurePath(*receipt.DocID)
		require.Contains(t, reopened, asset)
		require.Contains(t, reopened, "logical_ref: "+ref.Reference)
		require.Contains(t, reopened, "sha256: "+ref.SHA256)
		require.Contains(t, reopened, "media_type: image/png")
		actual, err := os.ReadFile(filepath.Join(root, filepath.Dir(docPath), asset))
		require.NoError(t, err)
		require.Equal(t, payload[ref.Reference], actual)
		require.Equal(t, ref.SHA256, ephyoutbox.SHA256Bytes(actual))
	}

	renamed := filepath.ToSlash(filepath.Join(filepath.Dir(docPath), "renamed.md"))
	require.NoError(t, app.RenameFile(docPath, renamed))
	require.NoFileExists(t, filepath.Join(root, docPath))
	sameFolder, err := app.PreviewMarkdownForPath(renamed, reopened)
	require.NoError(t, err)
	require.Equal(t, 2, strings.Count(sameFolder, `<img src="/image/content/`))
	sameFolderExport, err := app.ExportPreviewHTML(renamed)
	require.NoError(t, err)
	sameFolderHTML, err := os.ReadFile(exportedFilePath(t, sameFolderExport))
	require.NoError(t, err)
	require.Equal(t, 2, strings.Count(string(sameFolderHTML), `<img src="data:image/png;base64,`))

	docPath = "content/moved/renamed.md"
	movedAsset := func(i int) string {
		return filepath.ToSlash(filepath.Join(filepath.Dir(docPath), proposal.SourceRefs[i].FigurePath(*receipt.DocID)))
	}
	conflict := filepath.Join(root, movedAsset(1))
	require.NoError(t, os.MkdirAll(filepath.Dir(conflict), 0700))
	require.NoError(t, os.WriteFile(conflict, analysis, 0600))
	require.ErrorContains(t, app.RenameFile(renamed, docPath), "destination experiment figure differs")
	require.FileExists(t, filepath.Join(root, renamed))
	require.NoFileExists(t, filepath.Join(root, docPath))
	require.NoFileExists(t, filepath.Join(root, movedAsset(0)))
	require.NoError(t, os.Remove(conflict))
	require.NoError(t, app.RenameFile(renamed, docPath))
	require.NoFileExists(t, filepath.Join(root, renamed))
	require.FileExists(t, firstAsset)
	moved, err := os.ReadFile(filepath.Join(root, docPath))
	require.NoError(t, err)
	sameFolderText, err := app.LoadFile(docPath)
	require.NoError(t, err)
	require.Equal(t, reopened, sameFolderText)

	head, err = app.vcs.Repository().Head()
	require.NoError(t, err)
	commit, err = app.vcs.Repository().CommitObject(head.Hash())
	require.NoError(t, err)
	_, err = commit.File(renamed)
	require.Error(t, err)
	committed, err = commit.File(docPath)
	require.NoError(t, err)
	committedText, err = committed.Contents()
	require.NoError(t, err)
	require.Equal(t, string(moved), committedText)
	for i, ref := range proposal.SourceRefs {
		file, err := commit.File(movedAsset(i))
		require.NoError(t, err)
		raw, err := file.Contents()
		require.NoError(t, err)
		require.Equal(t, ref.SHA256, ephyoutbox.SHA256Bytes([]byte(raw)))
	}

	preview, err := app.PreviewMarkdownForPath(docPath, reopened)
	require.NoError(t, err)
	require.Equal(t, 2, strings.Count(preview, `<img src="/image/content/moved/`))
	for i, ref := range proposal.SourceRefs {
		require.Contains(t, preview, "/image/"+movedAsset(i))
		raw, err := os.ReadFile(filepath.Join(root, movedAsset(i)))
		require.NoError(t, err)
		require.Equal(t, ref.SHA256, ephyoutbox.SHA256Bytes(raw))
	}
	fileHTML, _, err := karterenderer.RenderMarkdown(root, docPath)
	require.NoError(t, err)
	require.Equal(t, 2, strings.Count(fileHTML, `<img src="file:`))

	exportURL, err := app.ExportPreviewHTML(docPath)
	require.NoError(t, err)
	exported, err := os.ReadFile(exportedFilePath(t, exportURL))
	require.NoError(t, err)
	html := string(exported)
	require.Equal(t, 2, strings.Count(html, `<img src="data:image/png;base64,`))
	require.Equal(t, 2, strings.Count(html, "<figcaption>"))
	for _, content := range []string{
		base64.StdEncoding.EncodeToString(analysis), base64.StdEncoding.EncodeToString(result),
		"Analysis state: scores 36, 42, and 48.", "Reviewed result: mean 42, verification pending.",
		"Source: Synthetic dashboard", "Captured before verification", `alt="Three scores in a list"`,
		`alt="Mean and verification status"`, `href="#evidence-1"`, `href="#evidence-2"`,
	} {
		require.Contains(t, html, content)
	}

	t.Run("PDF", func(t *testing.T) {
		if os.Getenv("KARTE_PDF_BINARY") == "" {
			t.Skip("set KARTE_PDF_BINARY to run the PDF export fixture")
		}
		for _, tool := range []string{"pdfimages", "pdftotext", "pdftohtml"} {
			if _, err := exec.LookPath(tool); err != nil {
				t.Skipf("%s is needed to verify the PDF output", tool)
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		out := filepath.Join(t.TempDir(), "figures.pdf")
		require.NoError(t, exportHTMLToPDFWithRenderer(ctx, html, out))
		images, err := exec.CommandContext(ctx, "pdfimages", "-list", out).CombinedOutput()
		require.NoError(t, err, "%s", images)
		imageRows := regexp.MustCompile(`(?m)^\s*\d+\s+\d+\s+image\s+480\s+100\s`)
		require.Len(t, imageRows.FindAll(images, -1), 2)
		plain, err := exec.CommandContext(ctx, "pdftotext", out, "-").CombinedOutput()
		require.NoError(t, err, "%s", plain)
		for _, want := range []string{"Analysis state: scores 36, 42, and 48.", "Reviewed result: mean 42, verification pending.", "Source: Synthetic dashboard", "Figure 1", "Figure 2"} {
			require.Contains(t, string(plain), want)
		}
		links, err := exec.CommandContext(ctx, "pdftohtml", "-stdout", "-i", out).CombinedOutput()
		require.NoError(t, err, "%s", links)
		linkHTML := strings.ReplaceAll(string(links), "&#160;", " ")
		require.Contains(t, linkHTML, `">Figure 1</a>`)
		require.Contains(t, linkHTML, `">Figure 2</a>`)
	})

	require.NoError(t, os.WriteFile(filepath.Join(root, movedAsset(0)), result, 0600))
	_, err = app.ExportPreviewHTML(docPath)
	require.ErrorContains(t, err, "experiment figure SHA-256 does not match")
}
