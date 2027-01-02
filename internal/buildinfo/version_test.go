package buildinfo

import (
	"slices"
	"testing"
)

func TestLinkFlags(t *testing.T) {
	const gitSHA = "abcdef0123456789abcdef0123456789abcdef01"
	const envSHA = "fedcba9876543210fedcba9876543210fedcba98"
	for _, tc := range []struct {
		name, override, envCommit, tag, wantVersion string
		wantError                                   bool
	}{
		{name: "exact release tag", tag: "v0.9.0", wantVersion: "v0.9.0"},
		{name: "exact prerelease tag", tag: "v0.9.0-rc.1+build.01", wantVersion: "v0.9.0-rc.1+build.01"},
		{name: "no version tag", wantVersion: "0.0.0-dev+abcdef0"},
		{name: "commit override without tag", envCommit: envSHA, wantVersion: "0.0.0-dev+fedcba9"},
		{name: "version and commit overrides", override: "0.9.1", envCommit: envSHA, tag: "v0.9.0", wantVersion: "0.9.1"},
		{name: "tag name override", override: "v0.9.1", wantVersion: "v0.9.1"},
		{name: "invalid tag", tag: "v0.9", wantError: true},
		{name: "invalid version override", override: "v0.9.0 -s", wantError: true},
		{name: "invalid commit override", envCommit: "abcdef0", wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			git := func(args ...string) (string, error) {
				switch {
				case tc.envCommit == "" && slices.Equal(args, []string{"rev-parse", "HEAD"}):
					return gitSHA, nil
				case tc.override == "" && slices.Equal(args, []string{"describe", "--tags", "--exact-match", "--match", "v*", "HEAD"}):
					return tc.tag, nil
				default:
					t.Fatalf("unexpected git arguments: %q", args)
					return "", nil
				}
			}
			got, err := linkFlags(tc.override, tc.envCommit, git)
			if tc.wantError {
				if err == nil {
					t.Fatalf("invalid version or commit accepted: %s", got)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			commit := tc.envCommit
			if commit == "" {
				commit = gitSHA
			}
			want := "-X karte/internal/buildinfo.Version=" + tc.wantVersion + " -X karte/internal/buildinfo.Commit=" + commit
			if got != want {
				t.Fatalf("link flags = %q, want %q", got, want)
			}
		})
	}
}

func TestTagVersion(t *testing.T) {
	for _, tag := range []string{"0.9.0", "v01.9.0", "v0.9.0-rc.01", "v0.9.0-rc..1", "v0.9.0+"} {
		if _, err := TagVersion(tag); err == nil {
			t.Errorf("invalid tag %q was accepted", tag)
		}
	}
	got, err := TagVersion("v0.9.0-rc.1+build.01")
	if err != nil || got != "0.9.0-rc.1+build.01" {
		t.Fatalf("TagVersion = %q, %v", got, err)
	}
}
