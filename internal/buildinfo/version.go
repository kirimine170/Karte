package buildinfo

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
)

const number = `(?:0|[1-9][0-9]*)`
const preID = `(?:` + number + `|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`

var (
	versionPattern = regexp.MustCompile(`^` + number + `\.` + number + `\.` + number +
		`(?:-` + preID + `(?:\.` + preID + `)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`)
	commitPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)
)

// TagVersion は有効な版タグから先頭の v を外す．
func TagVersion(tag string) (string, error) {
	version, ok := strings.CutPrefix(tag, "v")
	if !ok || !versionPattern.MatchString(version) {
		return "", fmt.Errorf("タグ %q は v で始まる semver で指定してください", tag)
	}
	return version, nil
}

func ValidCommit(commit string) bool {
	return commitPattern.MatchString(commit)
}

// LinkFlags はデスクトップアプリに版とコミットを埋め込むリンカの引数を返す．
func LinkFlags(ctx context.Context) (string, error) {
	return linkFlags(os.Getenv("KARTE_VERSION"), os.Getenv("GITHUB_SHA"), func(args ...string) (string, error) {
		out, err := exec.CommandContext(ctx, "git", args...).Output()
		var exitErr *exec.ExitError
		if args[0] == "describe" && errors.As(err, &exitErr) && exitErr.ExitCode() == 128 {
			// HEAD に該当するタグがないときの終了コード．
			return "", nil
		}
		if err != nil {
			return "", fmt.Errorf("git %s に失敗しました: %w", args[0], err)
		}
		return strings.TrimSpace(string(out)), nil
	})
}

func linkFlags(version, commit string, git func(...string) (string, error)) (string, error) {
	if commit == "" {
		var err error
		commit, err = git("rev-parse", "HEAD")
		if err != nil {
			return "", err
		}
	}
	if !ValidCommit(commit) {
		return "", fmt.Errorf("コミット SHA は 40 桁の小文字の十六進数で指定してください")
	}

	if version == "" {
		tag, err := git("describe", "--tags", "--exact-match", "--match", "v*", "HEAD")
		if err != nil {
			return "", err
		}
		if tag == "" {
			version = "0.0.0-dev+" + commit[:7]
		} else {
			if _, err := TagVersion(tag); err != nil {
				return "", err
			}
			version = tag
		}
	} else if !versionPattern.MatchString(strings.TrimPrefix(version, "v")) {
		return "", fmt.Errorf("KARTE_VERSION は semver で指定してください")
	}

	return fmt.Sprintf("-X karte/internal/buildinfo.Version=%s -X karte/internal/buildinfo.Commit=%s", version, commit), nil
}
