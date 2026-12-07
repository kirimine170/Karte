// Package graph builds the document graph and maintains its stored links.
package graph

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"karte/internal/decisionlog"
	fm "karte/internal/frontmatter"
	gitvcs "karte/internal/git"
	"karte/internal/webpchunk"
)

// GraphNode represents a node in the graph
type GraphNode struct {
	ID     string   `json:"id"`              // Path-based ID (e.g., "doc:/path/to/file.md")
	DocID  string   `json:"docId,omitempty"` // Document ID (logical identifier, persistent across renames)
	Label  string   `json:"label"`
	Kind   string   `json:"kind"`
	Exists bool     `json:"exists"`
	DegIn  int      `json:"degIn"`
	DegOut int      `json:"degOut"`
	Tags   []string `json:"tags"`
	Hash   string   `json:"hash,omitempty"` // SHA256 hash of the file content
}

// GraphEdge represents an edge in the graph
type GraphEdge struct {
	ID            string `json:"id"`
	Source        string `json:"source"`                // Path-based source ID (backward compatibility)
	Target        string `json:"target"`                // Path-based target ID (backward compatibility)
	SourceDocID   string `json:"sourceDocId,omitempty"` // Document ID of source (logical identifier)
	TargetDocID   string `json:"targetDocId,omitempty"` // Document ID of target (logical identifier)
	Kind          string `json:"kind"`
	Weight        int    `json:"weight"`
	TargetHash    string `json:"targetHash,omitempty"`    // Hash of target file when link was created
	SourceHash    string `json:"sourceHash,omitempty"`    // Hash of source file when link was created
	LinkVersion   int    `json:"linkVersion,omitempty"`   // Version number when link was created
	TargetUpdated bool   `json:"targetUpdated,omitempty"` // True if target file has been updated since link creation
	ToVersionMode string `json:"toVersionMode,omitempty"` // "latest" or "pinned" (for future version management)
	ToVersionID   string `json:"toVersionId,omitempty"`   // Version ID when pinned (content_hash)
}

// GraphData represents the complete graph structure
type GraphData struct {
	Nodes []GraphNode `json:"nodes"`
	Edges []GraphEdge `json:"edges"`
	Meta  GraphMeta   `json:"meta"`
}

// GraphMeta contains metadata about the graph
type GraphMeta struct {
	Directed bool `json:"directed"`
}

// NodeKindForPath classifies a document as a note or a board.
func NodeKindForPath(path string) string {
	if strings.HasSuffix(strings.ToLower(filepath.ToSlash(path)), ".board.md") {
		return "board"
	}
	return "note"
}

// NodeDefaultTitleForPath derives a document title from its filename.
func NodeDefaultTitleForPath(path string) string {
	base := filepath.Base(path)
	lower := strings.ToLower(base)
	if strings.HasSuffix(lower, ".board.md") {
		return strings.TrimSuffix(base, ".board.md")
	}
	return strings.TrimSuffix(base, filepath.Ext(base))
}

// GetGraphData generates graph data from markdown files
func (s Service) GetGraphData() (*GraphData, error) {
	s.logInfo("Generating graph data...")

	contentDir := filepath.Join(s.DataDir, "content")
	if _, err := os.Stat(contentDir); os.IsNotExist(err) {
		return &GraphData{
			Nodes: []GraphNode{},
			Edges: []GraphEdge{},
			Meta:  GraphMeta{Directed: true},
		}, nil
	}

	// ファイル一覧を取得
	var files []string
	err := filepath.Walk(contentDir, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if rel, err := filepath.Rel(s.DataDir, p); err == nil && decisionlog.IsPath(rel) {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if info.Mode()&os.ModeSymlink != 0 && s.isDecisionStoragePath(p) {
			return nil
		}
		if !info.IsDir() && strings.HasSuffix(strings.ToLower(info.Name()), ".md") {
			// Store path relative to dataDir so it begins with "content/..."
			rel, _ := filepath.Rel(s.DataDir, p)
			files = append(files, filepath.ToSlash(rel))
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("failed to walk content directory: %v", err)
	}

	// ノードとエッジを生成
	nodes := make(map[string]*GraphNode)
	edges := make(map[string]*GraphEdge)
	edgeCounts := make(map[string]int) // source-target の参照回数

	// 各ファイルを処理
	for _, filePath := range files {
		nodeID := "doc:/" + strings.TrimPrefix(filePath, "content/")
		title := NodeDefaultTitleForPath(filePath)

		var fileHash string
		var fileContent string
		var frontMatter *fm.FrontMatter
		var docIDFromEnsure string // ensureDocIDで取得したdocIDを保持

		// ファイル内容を読み込み
		var tags []string
		var markdownBody string
		if content, err := os.ReadFile(filepath.Join(s.DataDir, filePath)); err == nil {
			fileContent = string(content)

			// Ensure doc_id exists (lazy assignment)
			// Never assign doc_id inside a synced Drive mirror: that would edit shared files behind the user's back.
			contentWithDocID, docID, err := fileContent, "", error(nil)
			if strings.HasPrefix(filePath, "content/shared/") {
				docID = fm.ExtractDocID(fileContent)
			} else {
				contentWithDocID, docID, err = s.EnsureDocID(fileContent)
			}
			if err != nil {
				s.logPrivate(fmt.Sprintf("Failed to ensure doc_id for %s: %v", filePath, err))
				// Continue with original content if doc_id generation fails
			} else {
				docIDFromEnsure = docID // ensureDocIDで取得したdocIDを保持
				if docID != "" && contentWithDocID != fileContent {
					// Save the updated content with doc_id if it was added
					absPath := filepath.Join(s.DataDir, filePath)
					if err := os.WriteFile(absPath, []byte(contentWithDocID), 0644); err != nil {
						s.logPrivate(fmt.Sprintf("Failed to save file with doc_id: %v", err))
					} else {
						fileContent = contentWithDocID
						s.logPrivate(fmt.Sprintf("Assigned doc_id to file: %s -> %s", filePath, docID))
					}
				}
			}

			title = extractTitleFromContent(fileContent, title)
			// タグを抽出
			tags = fm.ExtractTags(fileContent)
			// デバッグ: フロントマターのパース結果を確認
			frontMatter, body := fm.ParseFrontMatter(fileContent)
			if frontMatter != nil {
				s.logPrivate(fmt.Sprintf("File %s: frontmatter parsed - title: %q, tags: %q, theme: %q, doc_id: %q", filePath, frontMatter.Title, frontMatter.Tags, frontMatter.Theme, frontMatter.DocID))
				s.logPrivate(fmt.Sprintf("File %s: extracted tags: %v", filePath, tags))
			} else {
				s.logPrivate(fmt.Sprintf("File %s: no frontmatter found", filePath))
			}
			markdownBody = body
			if markdownBody == "" {
				markdownBody = fileContent // フロントマターがない場合
			}
			// ハッシュを計算（フルコンテンツ）
			fileHash = gitvcs.CalculateHash(fileContent)
		}

		// doc_idを取得（frontMatterから取得、なければensureDocIDで取得したdocIDを使用）
		var docID string
		if frontMatter != nil && frontMatter.DocID != "" {
			docID = frontMatter.DocID
		} else if docIDFromEnsure != "" {
			// frontMatterにdocIDがない場合、ensureDocIDで取得したdocIDを使用
			docID = docIDFromEnsure
		}

		// ノードを作成
		nodes[nodeID] = &GraphNode{
			ID:     nodeID,
			DocID:  docID,
			Label:  title,
			Kind:   NodeKindForPath(filePath),
			Exists: true,
			DegIn:  0,
			DegOut: 0,
			Tags:   tags,
			Hash:   fileHash,
		}

		// ファイル内容を解析してリンクを抽出（フロントマターを除いた本文を使用）
		if markdownBody != "" {
			links := s.ExtractLinks(markdownBody)
			s.logPrivate(fmt.Sprintf("File %s: found %d links", filePath, len(links)))
			for i, link := range links {
				targetID := s.ResolveLinkTarget(link, filePath)
				s.logPrivate(fmt.Sprintf("  Link %d: %s -> %s (kind: %s)", i+1, link.Target, targetID, link.Kind))
				if targetID != "" {
					// エッジの重みをカウント
					edgeKey := nodeID + "->" + targetID
					edgeCounts[edgeKey]++

					// ターゲットファイルのハッシュを取得（現在のバージョン）
					currentTargetHash := ""
					if targetNode, exists := nodes[targetID]; exists {
						currentTargetHash = targetNode.Hash
					} else {
						// ターゲットファイルがまだ処理されていない場合、ファイルを読み込んでハッシュを計算
						if strings.HasPrefix(targetID, "doc:/") {
							targetPath := strings.TrimPrefix(targetID, "doc:/")
							targetFilePath := filepath.Join(s.DataDir, "content", targetPath)
							if targetContent, err := os.ReadFile(targetFilePath); err == nil {
								currentTargetHash = gitvcs.CalculateHash(string(targetContent))
							}
						}
					}

					// エッジIDを生成
					edgeID := fmt.Sprintf("e_%s_%s", strings.ReplaceAll(nodeID, "/", "_"), strings.ReplaceAll(targetID, "/", "_"))

					// ターゲットノードのdoc_idを取得
					var targetDocID string
					if targetNode, exists := nodes[targetID]; exists {
						targetDocID = targetNode.DocID
					} else if strings.HasPrefix(targetID, "doc:/") {
						// ターゲットファイルがまだ処理されていない場合、ファイルを読み込んでdoc_idを取得
						targetPath := strings.TrimPrefix(targetID, "doc:/")
						targetFilePath := filepath.Join(s.DataDir, "content", targetPath)
						if targetContent, err := os.ReadFile(targetFilePath); err == nil {
							if targetFM, _ := fm.ParseFrontMatter(string(targetContent)); targetFM != nil {
								targetDocID = targetFM.DocID
							}
						}
					}

					// 既存のエッジがあるかチェックして、ターゲットの更新状況を判定
					targetUpdated := false
					storedTargetHash := currentTargetHash // デフォルトは現在のハッシュ

					if existingEdge, exists := edges[edgeID]; exists && existingEdge.TargetHash != "" {
						// 既存のエッジがあり、以前のターゲットハッシュが記録されている場合
						storedTargetHash = existingEdge.TargetHash // 以前記録されたハッシュを保持

						// 現在のターゲットハッシュと以前のハッシュを比較
						if currentTargetHash != "" && storedTargetHash != "" && currentTargetHash != storedTargetHash {
							targetUpdated = true
						}
					}

					// エッジを作成または更新
					// リンク作成時は常にpinnedバージョンとして記録（リンク作成時のターゲットのバージョンを固定）
					toVersionMode := "pinned"
					toVersionID := storedTargetHash // リンク作成時のターゲットのハッシュをバージョンIDとして保存
					if toVersionID == "" {
						// 初回リンク作成時は現在のハッシュを使用
						toVersionID = currentTargetHash
						toVersionMode = "pinned"
					}

					edges[edgeID] = &GraphEdge{
						ID:            edgeID,
						Source:        nodeID,
						Target:        targetID,
						SourceDocID:   docID,
						TargetDocID:   targetDocID,
						Kind:          link.Kind,
						Weight:        edgeCounts[edgeKey],
						SourceHash:    fileHash,
						TargetHash:    storedTargetHash, // 以前のハッシュを保持（初回は現在のハッシュ）
						TargetUpdated: targetUpdated,
						ToVersionMode: toVersionMode,
						ToVersionID:   toVersionID,
					}
					s.logPrivate(fmt.Sprintf("    Created edge with SourceDocID=%s, TargetDocID=%s, ToVersionMode=%s, TargetUpdated=%v", docID, targetDocID, toVersionMode, targetUpdated))
					sourceHashShort := ""
					if len(fileHash) >= 8 {
						sourceHashShort = fileHash[:8]
					}
					targetHashShort := ""
					if len(storedTargetHash) >= 8 {
						targetHashShort = storedTargetHash[:8]
					}
					updateStatus := ""
					if targetUpdated {
						updateStatus = " [TARGET UPDATED]"
					}
					s.logPrivate(fmt.Sprintf("    Created edge: %s -> %s (weight: %d, sourceHash: %s, targetHash: %s)%s", nodeID, targetID, edgeCounts[edgeKey], sourceHashShort, targetHashShort, updateStatus))
				}
			}
		} else {
			s.logPrivate(fmt.Sprintf("Failed to read file %s: %v", filePath, err))
		}
	}

	// 存在しないファイルのノードを作成（エッジの作成後）
	for _, edge := range edges {
		// ターゲットノードが存在しない場合
		if _, exists := nodes[edge.Target]; !exists {
			if strings.HasPrefix(edge.Target, "doc:/") {
				path := strings.TrimPrefix(edge.Target, "doc:/")
				title := NodeDefaultTitleForPath(path)

				// ファイルが存在する場合はフロントマターからタイトルとタグを取得
				var tags []string
				filePath := filepath.Join(s.DataDir, "content", path)
				if content, err := os.ReadFile(filePath); err == nil {
					fileContent := string(content)
					title = extractTitleFromContent(fileContent, title)
					tags = fm.ExtractTags(fileContent)
					nodes[edge.Target] = &GraphNode{
						ID:     edge.Target,
						Label:  title,
						Kind:   NodeKindForPath(filepath.Join("content", path)),
						Exists: true, // ファイルが存在する
						DegIn:  0,
						DegOut: 0,
						Tags:   tags,
					}
				} else {
					nodes[edge.Target] = &GraphNode{
						ID:     edge.Target,
						Label:  title,
						Kind:   NodeKindForPath(filepath.Join("content", path)),
						Exists: false,
						DegIn:  0,
						DegOut: 0,
						Tags:   []string{},
					}
				}
				s.logPrivate(fmt.Sprintf("Created missing target node: %s", edge.Target))
			} else if strings.HasPrefix(edge.Target, "img:/") {
				path := strings.TrimPrefix(edge.Target, "img:/")
				title := filepath.Base(path)

				// Read tags from WebP file if it's a WebP image
				var tags []string
				imageAbsPath := filepath.Join(s.DataDir, filepath.FromSlash(path))
				if strings.ToLower(filepath.Ext(path)) == ".webp" {
					webpTags, err := webpchunk.ReadTagsFromWebP(imageAbsPath)
					if err != nil {
						s.logPrivate(fmt.Sprintf("Failed to read tags from WebP chunk for %s: %v", path, err))
					} else {
						tags = webpTags
					}
				}

				nodes[edge.Target] = &GraphNode{
					ID:     edge.Target,
					Label:  title,
					Kind:   "asset:image",
					Exists: true, // 画像は存在すると仮定
					DegIn:  0,
					DegOut: 0,
					Tags:   tags,
				}
				s.logPrivate(fmt.Sprintf("Created missing image node: %s (tags: %v)", edge.Target, tags))
			}
		}

		// ソースノードが存在しない場合（念のため）
		if _, exists := nodes[edge.Source]; !exists && strings.HasPrefix(edge.Source, "doc:/") {
			path := strings.TrimPrefix(edge.Source, "doc:/")
			title := NodeDefaultTitleForPath(path)

			// ファイルが存在する場合はフロントマターからタイトルとタグを取得
			var tags []string
			filePath := filepath.Join(s.DataDir, "content", path)
			if content, err := os.ReadFile(filePath); err == nil {
				fileContent := string(content)
				title = extractTitleFromContent(fileContent, title)
				tags = fm.ExtractTags(fileContent)
				nodes[edge.Source] = &GraphNode{
					ID:     edge.Source,
					Label:  title,
					Kind:   NodeKindForPath(filepath.Join("content", path)),
					Exists: true, // ファイルが存在する
					DegIn:  0,
					DegOut: 0,
					Tags:   tags,
				}
			} else {
				nodes[edge.Source] = &GraphNode{
					ID:     edge.Source,
					Label:  title,
					Kind:   NodeKindForPath(filepath.Join("content", path)),
					Exists: false,
					DegIn:  0,
					DegOut: 0,
					Tags:   []string{},
				}
			}
			s.logPrivate(fmt.Sprintf("Created missing source node: %s", edge.Source))
		}
	}

	// 入出次数を計算
	for _, edge := range edges {
		if sourceNode, exists := nodes[edge.Source]; exists {
			sourceNode.DegOut++
		}
		if targetNode, exists := nodes[edge.Target]; exists {
			targetNode.DegIn++
		}
	}

	// 永続化されたリンク情報を読み込む
	linkInfoPath := filepath.Join(s.DataDir, ".mdsys", "links.json")
	persistedLinks := make(map[string]*GraphEdge)
	if linkData, err := os.ReadFile(linkInfoPath); err == nil {
		var persistedEdges []GraphEdge
		if err := json.Unmarshal(linkData, &persistedEdges); err == nil {
			for i := range persistedEdges {
				persistedLinks[persistedEdges[i].ID] = &persistedEdges[i]
			}
			s.logInfo(fmt.Sprintf("Loaded %d persisted link records", len(persistedLinks)))
		}
	}

	// 永続化された情報とマージして、ターゲット更新を検出
	for edgeID, edge := range edges {
		if persistedEdge, exists := persistedLinks[edgeID]; exists && persistedEdge.TargetHash != "" {
			// 永続化されたハッシュがある場合、それと比較
			currentHash := ""

			// まず、edge.Target（古いパス）で試す
			if targetNode, exists := nodes[edge.Target]; exists {
				currentHash = targetNode.Hash
				s.logPrivate(fmt.Sprintf("Target updated check for edge %s: found hash from nodes[%s]: %.8s", edgeID, edge.Target, currentHash))
			} else if strings.HasPrefix(edge.Target, "doc:/") {
				targetPath := strings.TrimPrefix(edge.Target, "doc:/")
				targetFilePath := filepath.Join(s.DataDir, "content", targetPath)
				if targetContent, err := os.ReadFile(targetFilePath); err == nil {
					currentHash = gitvcs.CalculateHash(string(targetContent))
					s.logPrivate(fmt.Sprintf("Target updated check for edge %s: found hash from file %s: %.8s", edgeID, targetPath, currentHash))
				} else {
					s.logPrivate(fmt.Sprintf("Target updated check for edge %s: file not found at %s (may be renamed)", edgeID, targetPath))
				}
			}

			// edge.Targetでファイルが見つからない場合（リネーム後）、TargetDocIDを使って現在のパスを取得
			if currentHash == "" && edge.TargetDocID != "" {
				s.logPrivate(fmt.Sprintf("Target updated check for edge %s: trying to resolve via TargetDocID %s", edgeID, edge.TargetDocID))
				docMapPath := filepath.Join(s.DataDir, ".mdsys", "doc_map.json")
				if docMapData, err := os.ReadFile(docMapPath); err == nil {
					var docMap map[string]string
					if err := json.Unmarshal(docMapData, &docMap); err == nil {
						if currentPath, exists := docMap[edge.TargetDocID]; exists && !s.isGraphDecisionPath(currentPath) {
							// doc_mapから取得したパスでファイルを読み込む
							// currentPathは "content/..." 形式なので、filepath.FromSlashで正規化してから結合
							normalizedPath := filepath.FromSlash(currentPath)
							targetFilePath := filepath.Join(s.DataDir, normalizedPath)
							s.logPrivate(fmt.Sprintf("Target updated check: attempting to read file at resolved path (doc_id=%s): %s -> %s", edge.TargetDocID, currentPath, targetFilePath))
							if targetContent, err := os.ReadFile(targetFilePath); err == nil {
								currentHash = gitvcs.CalculateHash(string(targetContent))
								s.logPrivate(fmt.Sprintf("Target updated check: resolved path via doc_map for doc_id %s: %s (hash: %.8s)", edge.TargetDocID, currentPath, currentHash))
							} else {
								s.logPrivate(fmt.Sprintf("Target updated check: failed to read file at resolved path %s (normalized: %s): %v", currentPath, targetFilePath, err))
								// フォールバック: 直接パスを試す（マルチバイト文字の問題の可能性）
								if targetContent2, err2 := os.ReadFile(filepath.Join(s.DataDir, currentPath)); err2 == nil {
									currentHash = gitvcs.CalculateHash(string(targetContent2))
									s.logPrivate(fmt.Sprintf("Target updated check: succeeded with direct path join for doc_id %s: %s (hash: %.8s)", edge.TargetDocID, currentPath, currentHash))
								} else {
									s.logPrivate(fmt.Sprintf("Target updated check: fallback also failed for %s: %v", currentPath, err2))
								}
							}
						} else {
							s.logPrivate(fmt.Sprintf("Target updated check: doc_id %s not found in doc_map", edge.TargetDocID))
						}
					} else {
						s.logPrivate(fmt.Sprintf("Target updated check: failed to parse doc_map.json: %v", err))
					}
				} else {
					s.logPrivate(fmt.Sprintf("Target updated check: failed to read doc_map.json: %v", err))
				}
			}

			if currentHash != "" && persistedEdge.TargetHash != currentHash {
				edge.TargetUpdated = true
				s.logPrivate(fmt.Sprintf("Target updated detected for edge %s: old=%.8s, new=%.8s", edgeID, persistedEdge.TargetHash, currentHash))
			} else if currentHash == "" {
				s.logPrivate(fmt.Sprintf("Target updated check for edge %s: currentHash is empty, cannot determine if updated", edgeID))
			} else {
				s.logPrivate(fmt.Sprintf("Target updated check for edge %s: hash unchanged (old=%.8s, new=%.8s)", edgeID, persistedEdge.TargetHash, currentHash))
			}
			// 永続化されたハッシュを保持（リンク作成時のハッシュ）
			edge.TargetHash = persistedEdge.TargetHash
		}
		// 新しいエッジの場合、現在のハッシュが既にedge.TargetHashに設定されている
	}

	// 画像ファイルを列挙して、画像ノードを作成または更新（タグを読み取る）
	imageList := s.images()
	for _, imageItem := range imageList {
		imageNodeID := "img:/" + imageItem.Path
		title := imageItem.Name

		// Read tags from WebP file if it's a WebP image
		var tags []string
		imageAbsPath := filepath.Join(s.DataDir, filepath.FromSlash(imageItem.Path))
		if strings.ToLower(filepath.Ext(imageItem.Path)) == ".webp" {
			webpTags, err := webpchunk.ReadTagsFromWebP(imageAbsPath)
			if err != nil {
				s.logPrivate(fmt.Sprintf("Failed to read tags from WebP chunk for %s: %v", imageItem.Path, err))
			} else {
				tags = webpTags
			}
		}

		// Create or update image node
		if existingNode, exists := nodes[imageNodeID]; exists {
			// Update existing node with tags
			existingNode.Tags = tags
			s.logPrivate(fmt.Sprintf("Updated image node tags: %s (tags: %v)", imageNodeID, tags))
		} else {
			// Create new image node
			nodes[imageNodeID] = &GraphNode{
				ID:     imageNodeID,
				Label:  title,
				Kind:   "asset:image",
				Exists: true,
				DegIn:  0,
				DegOut: 0,
				Tags:   tags,
			}
			s.logPrivate(fmt.Sprintf("Created image node: %s (tags: %v)", imageNodeID, tags))
		}
	}

	// スライスに変換
	var nodeList []GraphNode
	for _, node := range nodes {
		nodeList = append(nodeList, *node)
	}

	var edgeList []GraphEdge
	for _, edge := range edges {
		edgeList = append(edgeList, *edge)
	}

	// タグノードを作成し、同じタグを持つドキュメントと接続
	tagNodes := make(map[string]*GraphNode)
	tagNodeCount := 0
	for _, node := range nodeList {
		if len(node.Tags) > 0 {
			s.logPrivate(fmt.Sprintf("Node %s has %d tags: %v", node.ID, len(node.Tags), node.Tags))
		}
		for _, tag := range node.Tags {
			if tag == "" {
				continue
			}
			tagID := "tag:/" + tag

			// タグノードが存在しない場合は作成
			if _, exists := tagNodes[tagID]; !exists {
				tagNodes[tagID] = &GraphNode{
					ID:     tagID,
					Label:  "#" + tag,
					Kind:   "tag",
					Exists: true,
					DegIn:  0,
					DegOut: 0,
					Tags:   []string{},
				}
				tagNodeCount++
				s.logPrivate(fmt.Sprintf("Creating tag node: %s (label: #%s)", tagID, tag))
			}

			// ドキュメントノードとタグノードを接続するエッジを作成
			edgeID := fmt.Sprintf("tag_edge_%s_%s", strings.ReplaceAll(node.ID, "/", "_"), strings.ReplaceAll(tagID, "/", "_"))
			edgeList = append(edgeList, GraphEdge{
				ID:     edgeID,
				Source: node.ID,
				Target: tagID,
				Kind:   "tag",
				Weight: 1,
			})
			s.logPrivate(fmt.Sprintf("Created tag edge: %s -> %s", node.ID, tagID))

			// タグノードの入次数を増やす
			tagNodes[tagID].DegIn++
			// ドキュメントノードの出次数を増やす（既にカウントされている可能性があるが、念のため）
		}
	}

	// タグノードをノードリストに追加
	for _, tagNode := range tagNodes {
		nodeList = append(nodeList, *tagNode)
	}
	s.logInfo(fmt.Sprintf("Created %d tag nodes (total nodes: %d, total edges: %d)", tagNodeCount, len(nodeList), len(edgeList)))

	// リンク情報を永続化
	if linkInfoJSON, err := json.MarshalIndent(edgeList, "", "  "); err == nil {
		if err := os.MkdirAll(filepath.Dir(linkInfoPath), 0755); err == nil {
			if err := os.WriteFile(linkInfoPath, linkInfoJSON, 0644); err == nil {
				s.logInfo(fmt.Sprintf("Saved %d link records", len(edgeList)))
			}
		}
	}

	// doc_idからパスへのマッピングを保存
	docMapPath := filepath.Join(s.DataDir, ".mdsys", "doc_map.json")
	docMap := make(map[string]string)

	// 既存のマッピングを読み込む
	if data, err := os.ReadFile(docMapPath); err == nil {
		if err := json.Unmarshal(data, &docMap); err != nil {
			s.logError("Failed to parse doc_id mappings")
			docMap = make(map[string]string)
		}
	}

	// 各ノードのdoc_idとパスのマッピングを更新
	for _, node := range nodeList {
		if node.DocID != "" && strings.HasPrefix(node.ID, "doc:/") {
			path := strings.TrimPrefix(node.ID, "doc:/")
			contentPath := filepath.Join("content", path)
			docMap[node.DocID] = contentPath
		}
	}

	// マッピングを保存
	if docMapJSON, err := json.MarshalIndent(docMap, "", "  "); err == nil {
		if err := os.MkdirAll(filepath.Dir(docMapPath), 0755); err == nil {
			if err := os.WriteFile(docMapPath, docMapJSON, 0644); err == nil {
				s.logInfo(fmt.Sprintf("Saved %d doc_id mappings", len(docMap)))
			} else {
				s.logError("Failed to write doc_id mappings")
			}
		}
	} else {
		s.logError("Failed to encode doc_id mappings")
	}

	// デバッグ用：ノードIDとエッジの詳細をログ出力
	s.logInfo(fmt.Sprintf("Generated graph with %d nodes and %d edges", len(nodeList), len(edgeList)))

	return &GraphData{
		Nodes: nodeList,
		Edges: edgeList,
		Meta:  GraphMeta{Directed: true},
	}, nil
}

// LinkInfo represents a link found in markdown content
type LinkInfo struct {
	Target string
	Kind   string
}

// extractTitleFromContent extracts title from frontmatter
func extractTitleFromContent(content, defaultTitle string) string {
	return fm.ExtractTitle(content, defaultTitle)
}

// UpdateLinkToLatest updates a link to reference the latest version instead of a pinned version
func (s Service) UpdateLinkToLatest(sourceDocID, targetDocID string) error {
	s.logInfo(fmt.Sprintf("UpdateLinkToLatest: sourceDocID=%s, targetDocID=%s", sourceDocID, targetDocID))

	// Load links.json
	linkInfoPath := filepath.Join(s.DataDir, ".mdsys", "links.json")
	var edges []GraphEdge

	// Read existing links
	if linkData, err := os.ReadFile(linkInfoPath); err == nil {
		if err := json.Unmarshal(linkData, &edges); err != nil {
			s.logError(fmt.Sprintf("Failed to parse links.json: %v", err))
			return fmt.Errorf("failed to parse links.json: %v", err)
		}
	} else {
		return fmt.Errorf("failed to read links.json: %v", err)
	}

	// Find and update the matching edge
	found := false
	for i := range edges {
		if edges[i].SourceDocID == sourceDocID && edges[i].TargetDocID == targetDocID {
			edges[i].ToVersionMode = "latest"
			edges[i].TargetUpdated = false
			// Update ToVersionID to current target hash
			if strings.HasPrefix(edges[i].Target, "doc:/") {
				targetPath := strings.TrimPrefix(edges[i].Target, "doc:/")
				targetFilePath := filepath.Join(s.DataDir, "content", targetPath)
				if targetContent, err := os.ReadFile(targetFilePath); err == nil {
					currentHash := gitvcs.CalculateHash(string(targetContent))
					edges[i].ToVersionID = currentHash
					edges[i].TargetHash = currentHash
				}
			}
			found = true
			s.logInfo(fmt.Sprintf("Updated edge %s -> %s to latest version", edges[i].Source, edges[i].Target))
			break
		}
	}

	if !found {
		return fmt.Errorf("link not found: sourceDocID=%s, targetDocID=%s", sourceDocID, targetDocID)
	}

	// Save updated links
	if linkInfoJSON, err := json.MarshalIndent(edges, "", "  "); err == nil {
		if err := os.MkdirAll(filepath.Dir(linkInfoPath), 0755); err == nil {
			if err := os.WriteFile(linkInfoPath, linkInfoJSON, 0644); err == nil {
				s.logInfo(fmt.Sprintf("Saved updated link records to %s", linkInfoPath))
			} else {
				return fmt.Errorf("failed to write links.json: %v", err)
			}
		} else {
			return fmt.Errorf("failed to create directory: %v", err)
		}
	} else {
		return fmt.Errorf("failed to marshal links: %v", err)
	}

	return nil
}

// ExtractLinks extracts various types of links from markdown content
func (s Service) ExtractLinks(content string) []LinkInfo {
	var links []LinkInfo

	// Wikiリンク [[title]] または [[title|display]]
	wikiLinkRegex := regexp.MustCompile(`\[\[([^|\]]+)(?:\|([^\]]+))?\]\]`)
	matches := wikiLinkRegex.FindAllStringSubmatch(content, -1)
	s.logInfo(fmt.Sprintf("Found %d wiki links", len(matches)))
	for _, match := range matches {
		title := match[1]
		// .md拡張子を追加
		if !strings.HasSuffix(strings.ToLower(title), ".md") {
			title += ".md"
		}
		links = append(links, LinkInfo{Target: title, Kind: "wikilink"})
		s.logPrivate(fmt.Sprintf("Wiki link: %s", title))
	}

	// Markdownリンク [text](url)
	markdownLinkRegex := regexp.MustCompile(`\[([^\]]+)\]\(([^)]+)\)`)
	matches = markdownLinkRegex.FindAllStringSubmatch(content, -1)
	s.logInfo(fmt.Sprintf("Found %d markdown links", len(matches)))
	for _, match := range matches {
		url := match[2]
		if strings.HasSuffix(strings.ToLower(url), ".md") {
			links = append(links, LinkInfo{Target: url, Kind: "markdown_link"})
			s.logPrivate(fmt.Sprintf("Markdown link: %s", url))
		}
	}

	// 画像リンク ![alt](src)
	imgLinkRegex := regexp.MustCompile(`!\[([^\]]*)\]\(([^)]+)\)`)
	matches = imgLinkRegex.FindAllStringSubmatch(content, -1)
	s.logInfo(fmt.Sprintf("Found %d image links", len(matches)))
	// imgLinkTrimRegex := regexp.MustCompile(`\s*".*?"`)
	for _, match := range matches {
		// src := imgLinkTrimRegex.ReplaceAllString(match[2], "")
		src := match[2]
		links = append(links, LinkInfo{Target: src, Kind: "img"})
		s.logPrivate(fmt.Sprintf("Image link: %s", src))
	}

	// 引用 > text 内のWikiリンク
	quoteRegex := regexp.MustCompile(`(?m)^>\s*.*?\[\[([^|\]]+)(?:\|([^\]]+))?\]\].*$`)
	matches = quoteRegex.FindAllStringSubmatch(content, -1)
	s.logInfo(fmt.Sprintf("Found %d quote blocks with wiki links", len(matches)))
	for _, match := range matches {
		title := match[1]
		if !strings.HasSuffix(strings.ToLower(title), ".md") {
			title += ".md"
		}
		links = append(links, LinkInfo{Target: title, Kind: "quote"})
		s.logPrivate(fmt.Sprintf("Quote link: %s", title))
	}

	s.logInfo(fmt.Sprintf("Total links extracted: %d", len(links)))
	return links
}

// isGraphDecisionPath checks literal and encoded paths and filesystem aliases.
func (s Service) isGraphDecisionPath(relative string) bool {
	for _, path := range []string{relative, decodedGraphPath(relative)} {
		path = strings.ReplaceAll(path, "\\", "/")
		absolute := path
		if filePath, isFileURL := strings.CutPrefix(absolute, "file://"); isFileURL {
			absolute = filePath
			if strings.HasPrefix(absolute, "/") && filepath.VolumeName(absolute[1:]) != "" {
				absolute = absolute[1:]
			}
		}
		if filepath.IsAbs(absolute) {
			rel, err := filepath.Rel(s.DataDir, absolute)
			if (err == nil && decisionlog.IsStoragePath(rel)) || s.isDecisionStoragePath(absolute) {
				return true
			}
		}
		path = strings.TrimLeft(path, "/")
		path = filepath.Clean(path)
		if decisionlog.IsStoragePath(path) || s.isDecisionStoragePath(filepath.Join(s.DataDir, path)) {
			return true
		}
	}
	return false
}

func decodedGraphPath(path string) string {
	decoded, err := url.PathUnescape(path)
	if err != nil {
		return path
	}
	return decoded
}

// ResolveLinkTarget resolves a link target to a node ID
func (s Service) ResolveLinkTarget(link LinkInfo, currentFile string) string {
	s.logPrivate(fmt.Sprintf("Resolving link: %s (kind: %s) from file: %s", link.Target, link.Kind, currentFile))

	switch link.Kind {
	case "wikilink", "markdown_link":
		// 相対パスを解決
		target := link.Target
		if s.isGraphDecisionPath(target) {
			return ""
		}
		if !strings.HasPrefix(target, "/") && !strings.HasPrefix(target, "http") {
			// 相対パスの場合、現在のファイルからの相対パスとして解決
			currentDir := filepath.Dir(currentFile)
			target = filepath.Join(currentDir, target)
			target = filepath.ToSlash(target)
		}
		docPath := strings.TrimPrefix(target, "content/")
		if s.isGraphDecisionPath(target) || s.isGraphDecisionPath(filepath.Join("content", docPath)) {
			return ""
		}
		result := "doc:/" + docPath
		s.logPrivate(fmt.Sprintf("Resolved link to: %s", result))
		return result
	case "img":
		if s.isGraphDecisionPath(link.Target) {
			return ""
		}
		result := "img:/" + link.Target
		s.logPrivate(fmt.Sprintf("Resolved link to: %s", result))
		return result
	default:
		s.logInfo(fmt.Sprintf("No resolution for link kind: %s", link.Kind))
		return ""
	}
}
