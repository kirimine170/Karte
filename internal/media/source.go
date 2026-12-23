package media

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"image"
	"io"
	"os"
	"path"
	"strings"

	"karte/internal/webpchunk"
	"karte/internal/webputil"

	"golang.org/x/image/riff"
)

func sourceName(name string) string {
	return strings.TrimSuffix(name, path.Ext(name)) + "_source.webp"
}

func sourceMarker(name string) string {
	return strings.TrimSuffix(name, path.Ext(name)) + ".webp.source"
}

func sourceHash(data []byte) string {
	return fmt.Sprintf("%x\n", sha256.Sum256(data))
}

func webpSource(root *os.Root, name string) (sourcePath string, marked bool) {
	source := sourceName(name)
	if _, err := fileInfo(root, name); err != nil {
		return "", false
	}
	if _, err := fileInfo(root, source); err != nil {
		return "", false
	}
	original, err := root.ReadFile(source)
	if err != nil {
		return "", false
	}
	if _, err := fileInfo(root, sourceMarker(name)); err == nil {
		marker, err := root.ReadFile(sourceMarker(name))
		if err == nil && string(marker) == sourceHash(original) {
			return source, true
		}
		return "", false
	}

	// Older imports can be identified by the original conversion output.
	img, format, err := image.Decode(bytes.NewReader(original))
	if err != nil {
		return "", false
	}
	var encoded bytes.Buffer
	if err := webputil.EncodeWebP(&encoded, img, format == "png" || format == "gif"); err != nil {
		return "", false
	}
	file, err := root.Open(name)
	if err != nil {
		return "", false
	}
	defer file.Close()
	if sameWebP(file, &encoded) {
		return source, false
	}
	return "", false
}

func sameWebP(actual, expected io.Reader) bool {
	actualType, a, err := riff.NewReader(actual)
	if err != nil || string(actualType[:]) != "WEBP" {
		return false
	}
	_, e, err := riff.NewReader(expected)
	if err != nil {
		return false
	}

	for {
		id, size, chunk, err := a.Next()
		if err == nil && (string(id[:]) == webpchunk.ChunkID || string(id[:]) == webpchunk.MetadataChunkID) {
			continue
		}
		wantID, wantSize, want, wantErr := e.Next()
		if err != nil || wantErr != nil {
			return err == io.EOF && wantErr == io.EOF
		}
		if id != wantID || size != wantSize {
			return false
		}
		data, err := io.ReadAll(chunk)
		if err != nil {
			return false
		}
		encoded, err := io.ReadAll(want)
		if err != nil || !bytes.Equal(data, encoded) {
			return false
		}
	}
}
