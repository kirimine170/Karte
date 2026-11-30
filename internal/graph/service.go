package graph

// Service builds graphs from files in DataDir. EnsureDocID is required when
// building a graph. The other hooks are optional.
type Service struct {
	DataDir               string
	EnsureDocID           func(string) (content, docID string, err error)
	ImageList             func() []Image
	IsDecisionStoragePath func(string) bool
	LogInfo               func(string)
	LogError              func(string)
	LogPrivate            func(string)
}

// Image is the gallery information needed for a graph node.
type Image struct {
	Path string
	Name string
}

func (s Service) images() []Image {
	if s.ImageList == nil {
		return nil
	}
	return s.ImageList()
}

func (s Service) isDecisionStoragePath(path string) bool {
	return s.IsDecisionStoragePath != nil && s.IsDecisionStoragePath(path)
}

func (s Service) logInfo(message string) {
	if s.LogInfo != nil {
		s.LogInfo(message)
	}
}

func (s Service) logError(message string) {
	if s.LogError != nil {
		s.LogError(message)
	}
}

func (s Service) logPrivate(message string) {
	if s.LogPrivate != nil {
		s.LogPrivate(message)
	}
}
