package main

import (
	"karte/internal/graph"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// Keep the graph models in the main namespace for Wails bindings.
type GraphNode graph.GraphNode
type GraphEdge graph.GraphEdge
type GraphMeta graph.GraphMeta

type GraphData struct {
	Nodes []GraphNode `json:"nodes"`
	Edges []GraphEdge `json:"edges"`
	Meta  GraphMeta   `json:"meta"`
}

type LinkInfo = graph.LinkInfo

func (a *App) graphService() graph.Service {
	return graph.Service{
		DataDir:               a.dataDir,
		EnsureDocID:           a.ensureDocID,
		ImageList:             a.graphImages,
		IsDecisionStoragePath: a.isDecisionStoragePath,
		LogInfo:               a.logInfo,
		LogError:              a.logError,
		LogPrivate:            a.logPrivate,
	}
}

func (a *App) graphImages() []graph.Image {
	items := a.GetImageList()
	images := make([]graph.Image, len(items))
	for i, item := range items {
		images[i] = graph.Image{Path: item.Path, Name: item.Name}
	}
	return images
}

// GetGraphData generates graph data from markdown files.
func (a *App) GetGraphData() (*GraphData, error) {
	data, err := a.graphService().GetGraphData()
	if err != nil {
		return nil, err
	}

	result := &GraphData{Meta: GraphMeta(data.Meta)}
	if data.Nodes != nil {
		result.Nodes = make([]GraphNode, len(data.Nodes))
		for i, node := range data.Nodes {
			result.Nodes[i] = GraphNode(node)
		}
	}
	if data.Edges != nil {
		result.Edges = make([]GraphEdge, len(data.Edges))
		for i, edge := range data.Edges {
			result.Edges[i] = GraphEdge(edge)
		}
	}
	return result, nil
}

// UpdateLinkToLatest updates a link to reference the latest version.
func (a *App) UpdateLinkToLatest(sourceDocID, targetDocID string) error {
	if err := a.graphService().UpdateLinkToLatest(sourceDocID, targetDocID); err != nil {
		return err
	}
	runtime.EventsEmit(a.ctx, "link-updated", map[string]interface{}{
		"sourceDocID": sourceDocID,
		"targetDocID": targetDocID,
	})
	return nil
}

func (a *App) extractLinks(content string) []LinkInfo {
	return a.graphService().ExtractLinks(content)
}

func (a *App) resolveLinkTarget(link LinkInfo, currentFile string) string {
	return a.graphService().ResolveLinkTarget(link, currentFile)
}
