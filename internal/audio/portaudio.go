//go:build windows || (darwin && !universal)

package audio

import "github.com/gordonklaus/portaudio"

// TerminatePortAudio releases PortAudio after all recorders have closed.
func TerminatePortAudio() error {
	portAudioMu.Lock()
	defer portAudioMu.Unlock()
	if !portAudioInitialized {
		return nil
	}
	if err := portaudio.Terminate(); err != nil {
		return err
	}
	portAudioInitialized = false
	return nil
}
