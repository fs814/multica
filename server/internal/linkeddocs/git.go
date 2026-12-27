package linkeddocs

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Keep the allowed hosts, ref handling and directory filters aligned with
// packages/core/docs/linked-folders.ts. Never use a Multica API client here.
func contentsURL(raw string) (*url.URL, string, error) {
	invalid := errors.New("expected a public HTTPS GitHub or Gitee folder")
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, "", invalid
	}
	host := strings.ToLower(u.Host)
	var base string
	switch host {
	case "github.com":
		base = "https://api.github.com/repos/"
	case "gitee.com":
		base = "https://gitee.com/api/v5/repos/"
	default:
		return nil, "", invalid
	}
	parts := strings.Split(strings.TrimRight(strings.TrimPrefix(u.EscapedPath(), "/"), "/"), "/")
	for i, s := range parts {
		parts[i], err = url.PathUnescape(s)
		if err != nil || (i != 3 && !segment(parts[i])) {
			return nil, "", invalid
		}
	}
	if len(parts) < 2 || (len(parts) > 2 && (len(parts) < 4 || parts[2] != "tree" || parts[3] == "")) {
		return nil, "", invalid
	}
	repo := strings.TrimSuffix(parts[1], ".git")
	if !segment(repo) {
		return nil, "", invalid
	}
	api, _ := url.Parse(base)
	api.Path += parts[0] + "/" + repo + "/contents"
	if len(parts) >= 4 {
		if parts[3] != "HEAD" {
			api.RawQuery = "ref=" + url.QueryEscape(parts[3])
		}
		if len(parts) > 4 {
			api.Path += "/" + strings.Join(parts[4:], "/")
		}
	}
	if host == "gitee.com" && strings.HasSuffix(api.Path, "/contents") && len(parts) <= 4 {
		api.Path += "/"
	}
	return api, host, nil
}

var publicGit = &http.Client{
	Timeout:       20 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (f Folder) readGit(ctx context.Context, p string, dir bool) ([]Entry, []byte, error) {
	u := *f.api
	if p != "" {
		u.Path = strings.TrimSuffix(u.Path, "/") + "/" + p
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("User-Agent", "Multica-Docs")
	resp, err := publicGit.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, nil, fmt.Errorf("%s HTTP %d, check public access and rate limits", f.Source, resp.StatusCode)
	}
	const limit = 4 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(body) > limit {
		return nil, nil, errors.New("invalid or oversized Git response")
	}
	if dir {
		var files []struct{ Type, Name string }
		if json.Unmarshal(body, &files) != nil || files == nil {
			return nil, nil, errors.New("expected a Git directory")
		}
		var entries []Entry
		for _, e := range files {
			if (e.Type == "dir" && segment(e.Name)) || (e.Type == "file" && document(e.Name)) {
				entries = append(entries, Entry{e.Name, e.Type == "dir"})
			}
		}
		return entries, nil, nil
	}
	var file struct {
		Type, Encoding string
		Content        *string
	}
	if json.Unmarshal(body, &file) != nil || file.Type != "file" || file.Encoding != "base64" || file.Content == nil {
		return nil, nil, errors.New("expected a Git text document up to 1 MiB")
	}
	data, err := base64.StdEncoding.DecodeString(*file.Content)
	return nil, data, err
}
