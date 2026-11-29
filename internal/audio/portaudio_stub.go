//go:build linux || (darwin && universal)

package audio

func TerminatePortAudio() error { return nil }
