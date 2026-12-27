// Package linkeddocs reads the same workspace registrations as Desktop doc-folders.ts.
// Each command reopens the registration, so unlinking or moving a checkout is immediate.
package linkeddocs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

const TaskDirEnv = "MULTICA_LINKED_DOCS_DIR"
const maxFile = 1 << 20

// Resolve before providers isolate HOME. Desktop supplies its exact userData
// root. The source launcher may start a Canary daemon before Electron starts.
func DesktopDir(ws string) string {
	if !segment(ws) || !filepath.IsLocal(ws) {
		return ""
	}
	base := os.Getenv("MULTICA_DESKTOP_DOCS_ROOT")
	if base == "" {
		config, err := os.UserConfigDir()
		if err != nil {
			return ""
		}
		name := "Multica"
		suffix := os.Getenv("DESKTOP_APP_SUFFIX")
		if os.Getenv("MULTICA_REPO_PATH") != "" || os.Getenv("MULTICA_DESKTOP_OFFLINE_SETUP") == "1" || suffix != "" {
			name += " Canary"
			if suffix != "" {
				if !segment(suffix) {
					return ""
				}
				name += " " + suffix
			}
		}
		base = filepath.Join(config, name, "doc-folders")
	}
	if !filepath.IsAbs(base) {
		return ""
	}
	return filepath.Join(base, ws)
}

type Folder struct {
	ID     string `json:"id"`
	Git    string `json:"git"`
	Source string `json:"source"`
	local  string
	api    *url.URL
}

func segment(s string) bool {
	return s != "" && !strings.HasPrefix(s, ".") && !strings.ContainsAny(s, `/\:`) && strings.IndexFunc(s, unicode.IsControl) < 0 && utf8.ValidString(s)
}

func document(s string) bool {
	switch strings.ToLower(path.Ext(s)) {
	case ".md", ".markdown", ".mdx", ".txt", ".rst", ".org", ".adoc", ".asciidoc":
		return segment(s)
	}
	return false
}

func validPath(p string) bool {
	if p == "" {
		return true
	}
	for _, part := range strings.Split(p, "/") {
		if !segment(part) || !filepath.IsLocal(part) {
			return false
		}
	}
	return true
}

func List(dir string) ([]Folder, error) {
	folders := []Folder{}
	if dir == "" {
		return folders, nil
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return folders, nil
	}
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || !e.Type().IsRegular() || !validID(id) {
			continue
		}
		f, err := Load(dir, id)
		if err != nil {
			return nil, err
		}
		folders = append(folders, f)
	}
	return folders, nil
}

func validID(s string) bool {
	return len(s) == 36 && uuid.Validate(s) == nil
}

func Load(dir, id string) (Folder, error) {
	var f Folder
	if dir == "" || !validID(id) {
		return f, errors.New("use a folder ID from multica doc linked list")
	}
	name := filepath.Join(dir, id+".json")
	info, err := os.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 65536 {
		return f, errors.New("unknown linked folder")
	}
	data, err := os.ReadFile(name)
	if err != nil {
		return f, err
	}
	var saved struct{ ID, Git, Local string }
	if json.Unmarshal(data, &saved) != nil || saved.ID != id || (saved.Local != "" && !filepath.IsAbs(saved.Local)) {
		return f, errors.New("invalid linked folder")
	}
	api, host, err := contentsURL(saved.Git)
	if err != nil {
		return f, err
	}
	f = Folder{ID: id, Git: saved.Git, local: saved.Local, Source: host, api: api}
	if saved.Local != "" {
		root, err := os.Lstat(saved.Local)
		switch {
		case errors.Is(err, fs.ErrNotExist): // Only an absent checkout enables Git fallback.
		case err != nil || !root.IsDir():
			f.Source = "unavailable"
		default:
			f.Source = "local"
		}
	}
	return f, nil
}

type Entry struct {
	Name      string `json:"name"`
	Directory bool   `json:"directory"`
}

type Page struct {
	Folder
	Path    string  `json:"path"`
	Entries []Entry `json:"entries,omitempty"`
	Text    *string `json:"text,omitempty"`
}

func (f Folder) Open(ctx context.Context, p string, dir bool) (Page, error) {
	page := Page{Folder: f, Path: p}
	if !validPath(p) || (!dir && !document(path.Base(p))) {
		return page, errors.New("invalid document path or extension")
	}
	var data []byte
	var err error
	switch f.Source {
	case "local":
		page.Entries, data, err = f.readLocal(p, dir)
	case "github.com", "gitee.com":
		page.Entries, data, err = f.readGit(ctx, p, dir)
	default:
		return page, errors.New("local directory unavailable")
	}
	if err != nil {
		return page, err
	}
	if !dir {
		if len(data) > maxFile || !utf8.Valid(data) || slices.Contains(data, byte(0)) {
			return page, errors.New("expected a UTF-8 document up to 1 MiB")
		}
		text := string(data)
		page.Text = &text
	}
	return page, nil
}

func (f Folder) readLocal(p string, dir bool) ([]Entry, []byte, error) {
	root, err := os.OpenRoot(f.local)
	if err != nil {
		return nil, nil, errors.New("cannot open local Docs directory")
	}
	defer root.Close()
	name := "."
	if p != "" {
		for _, part := range strings.Split(p, "/") {
			name = filepath.Join(name, part)
			info, err := root.Lstat(name)
			if err != nil || (!info.IsDir() && !info.Mode().IsRegular()) {
				return nil, nil, errors.New("missing or unsupported local path")
			}
			if !info.IsDir() && info.Size() > maxFile {
				return nil, nil, errors.New("document exceeds 1 MiB")
			}
		}
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || dir != info.IsDir() || (!dir && !info.Mode().IsRegular()) {
		return nil, nil, errors.New("unexpected local document type")
	}
	if !dir {
		data, err := io.ReadAll(io.LimitReader(file, maxFile+1))
		return nil, data, err
	}
	files, err := file.ReadDir(-1)
	if err != nil {
		return nil, nil, err
	}
	var entries []Entry
	for _, e := range files {
		if (e.IsDir() && segment(e.Name())) || (e.Type().IsRegular() && document(e.Name())) {
			entries = append(entries, Entry{e.Name(), e.IsDir()})
		}
	}
	slices.SortFunc(entries, func(a, b Entry) int { return strings.Compare(a.Name, b.Name) })
	return entries, nil, nil
}

type Result struct {
	Folder
	Paths   []string `json:"paths"`
	Partial bool     `json:"partial"`
	Skipped int      `json:"skipped"`
}

// Search never sends the query to Git. Limit work per call and signal when
// the caller should narrow the search to a subdirectory.
func (f Folder) Search(ctx context.Context, query, start string) (Result, error) {
	result := Result{Folder: f, Paths: []string{}}
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" || !validPath(start) {
		return result, errors.New("provide a search term and a valid folder")
	}
	budget := 4096
	if f.Source != "local" {
		budget = 20
	}
	remaining := 32 << 20
	queue := []Entry{{start, true}}
	for len(queue) > 0 {
		item := queue[0]
		queue = queue[1:]
		if ctx.Err() != nil || budget <= 0 || remaining <= 0 || len(result.Paths) >= 40 {
			result.Partial = true
			break
		}
		if !item.Directory && strings.Contains(strings.ToLower(item.Name), query) {
			result.Paths = append(result.Paths, item.Name)
			continue
		}
		budget--
		page, err := f.Open(ctx, item.Name, item.Directory)
		if err != nil {
			if item.Name == start {
				return result, fmt.Errorf("open search directory: %w", err)
			}
			result.Skipped++
			result.Partial = true
			continue
		}
		if page.Text != nil {
			remaining -= len(*page.Text)
			if strings.Contains(strings.ToLower(*page.Text), query) {
				result.Paths = append(result.Paths, item.Name)
			}
		}
		for _, e := range page.Entries {
			if len(queue) >= 8192 {
				result.Partial = true
				break
			}
			queue = append(queue, Entry{path.Join(item.Name, e.Name), e.Directory})
		}
	}
	return result, nil
}
