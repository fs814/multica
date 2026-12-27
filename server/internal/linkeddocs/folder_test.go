package linkeddocs

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const id = "3fda88da-bc30-8f0d-8bd0-5cc421f4c742"

func write(t *testing.T, name, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

func register(t *testing.T, dir, local, git string) Folder {
	t.Helper()
	b, _ := json.Marshal(map[string]string{"id": id, "git": git, "local": local})
	write(t, filepath.Join(dir, id+".json"), string(b))
	f, err := Load(dir, id)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

type transport func(*http.Request) (*http.Response, error)

func (fn transport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }
func fakeGit(t *testing.T, fn func(*http.Request) string) {
	old := publicGit.Transport
	t.Cleanup(func() { publicGit.Transport = old })
	publicGit.Transport = transport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.Method != "GET" {
			t.Fatal("unexpected credentials or method")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(fn(r)))}, nil
	})
}

func TestLinkedDocsLocal(t *testing.T) {
	fakeGit(t, func(*http.Request) string { t.Fatal("unexpected network access"); return "" })
	dir, checkout := t.TempDir(), t.TempDir()
	f := register(t, dir, checkout, "https://github.com/team/manual")
	if f.Source != "local" {
		t.Fatal(f)
	}
	if _, err := f.Open(t.Context(), "missing.md", false); err == nil {
		t.Fatal("missing file")
	}
	if page, err := f.Open(t.Context(), "", true); err != nil || len(page.Entries) > 0 {
		t.Fatal(page, err)
	}
	write(t, filepath.Join(checkout, "notes", "one.md"), "Needle in text")
	write(t, filepath.Join(checkout, "notes", "two.txt"), "other")
	write(t, filepath.Join(checkout, ".git", "secret.md"), "needle")
	write(t, filepath.Join(checkout, "skip.py"), "needle")
	result, err := f.Search(t.Context(), "NEEDLE", "")
	if err != nil || result.Partial || strings.Join(result.Paths, ",") != "notes/one.md" {
		t.Fatal(result, err)
	}
	page, err := f.Open(t.Context(), result.Paths[0], false)
	if err != nil || *page.Text != "Needle in text" {
		t.Fatal(page, err)
	}
	data, _ := json.Marshal(page)
	if strings.Contains(string(data), checkout) {
		t.Fatal("exposed checkout path")
	}
	for _, bad := range []string{"../secret.md", ".git/secret.md", "/abs.md", "notes/../x.md", "notes//one.md", "skip.py", `..\escape.md`, "notes"} {
		if _, err := f.Open(t.Context(), bad, false); err == nil {
			t.Errorf("read %q", bad)
		}
	}
	write(t, filepath.Join(checkout, "binary.md"), "a\x00b")
	write(t, filepath.Join(checkout, "large.md"), strings.Repeat("z", maxFile+1))
	for _, bad := range []string{"binary.md", "large.md"} {
		if _, err := f.Open(t.Context(), bad, false); err == nil {
			t.Fatal(bad)
		}
	}
	if err := os.Symlink(filepath.Join(checkout, "notes"), filepath.Join(checkout, "alias")); err == nil {
		if _, err := f.Open(t.Context(), "alias/one.md", false); err == nil {
			t.Fatal("followed symlink")
		}
	}
	if _, err := Load(dir, "../"+id); err == nil {
		t.Fatal("accepted invalid folder ID")
	}
	if err := os.Remove(filepath.Join(dir, id+".json")); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir, id); err == nil {
		t.Fatal("read unlinked source")
	}
}

func TestLinkedDocsGit(t *testing.T) {
	for _, tc := range []struct{ git, api, ref string }{
		{"https://github.com/team/manual/tree/HEAD/Guides%20v1", "https://api.github.com/repos/team/manual/contents/Guides%20v1", ""},
		{"https://gitee.com/team/manual/tree/main/Notes", "https://gitee.com/api/v5/repos/team/manual/contents/Notes", "?ref=main"},
	} {
		t.Run(tc.api, func(t *testing.T) {
			dir := t.TempDir()
			f := register(t, dir, filepath.Join(dir, "missing"), tc.git)
			fakeGit(t, func(r *http.Request) string {
				switch r.URL.String() {
				case tc.api + tc.ref:
					return `[{"type":"file","name":"one.md"},{"type":"file","name":".env"},{"type":"dir","name":".."},{"type":"symlink","name":"secret.md"}]`
				case tc.api + "/one.md" + tc.ref:
					return `{"type":"file","encoding":"base64","content":"aGVsbG8="}`
				default:
					t.Fatal(r.URL)
					return ""
				}
			})
			result, err := f.Search(t.Context(), "hello", "")
			if err != nil || result.Partial || strings.Join(result.Paths, ",") != "one.md" {
				t.Fatal(result, err)
			}
		})
	}
	for _, bad := range []string{"http://github.com/a/b", "https://secret@github.com/a/b", "https://github.com.evil/a/b", "https://github.com/a/b/tree/main/%2e%2e", "https://gitee.com/a/b?token=secret", "https://github.com/a/b/tree/main/%2Fetc"} {
		if _, _, err := contentsURL(bad); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestLinkedDocsBounded(t *testing.T) {
	f := register(t, t.TempDir(), "", "https://github.com/team/manual")
	calls := 0
	fakeGit(t, func(r *http.Request) string { calls++; return `[{"type":"dir","name":"deep"}]` })
	result, err := f.Search(t.Context(), "phrase", "")
	if err != nil || !result.Partial || calls != 20 {
		t.Fatal(calls, err, result)
	}
}

func TestLinkedDocsDesktopProfiles(t *testing.T) {
	root := t.TempDir()
	t.Setenv("MULTICA_DESKTOP_DOCS_ROOT", root)
	if DesktopDir("ws") != filepath.Join(root, "ws") || DesktopDir("../ws") != "" {
		t.Fatal("invalid workspace binding")
	}
	t.Setenv("MULTICA_DESKTOP_DOCS_ROOT", "")
	t.Setenv("MULTICA_DESKTOP_OFFLINE_SETUP", "1")
	t.Setenv("DESKTOP_APP_SUFFIX", "test")
	if !strings.HasSuffix(DesktopDir("ws"), filepath.Join("Multica Canary test", "doc-folders", "ws")) {
		t.Fatal("wrong source profile")
	}
}
