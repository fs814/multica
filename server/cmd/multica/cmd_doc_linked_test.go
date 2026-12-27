package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/multica-ai/multica/server/internal/linkeddocs"
	"github.com/spf13/cobra"
)

func TestLinkedDocsTaskScope(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("MULTICA_WORKSPACE_ID", filepath.Base(dir))
	t.Setenv("MULTICA_AGENT_ID", "test-agent")
	t.Setenv(linkeddocs.TaskDirEnv, dir)
	t.Setenv("MULTICA_DESKTOP_DOCS_ROOT", t.TempDir())
	var output bytes.Buffer
	cmd := &cobra.Command{Use: "list"}
	cmd.SetContext(t.Context())
	cmd.SetOut(&output)
	cmd.Flags().String("workspace-id", "", "")
	const id = "47bb6cd3-9d41-8ad8-81f1-1c0d21720059"
	b, _ := json.Marshal(map[string]string{"id": id, "git": "https://github.com/team/manual", "local": t.TempDir()})
	if err := os.WriteFile(filepath.Join(dir, id+".json"), b, 0600); err != nil {
		t.Fatal(err)
	}
	if err := runDocLinked(cmd, nil); err != nil || !bytes.Contains(output.Bytes(), []byte(id)) {
		t.Fatal(output.String(), err)
	}
	if err := cmd.Flags().Set("workspace-id", "other"); err != nil {
		t.Fatal(err)
	}
	if err := runDocLinked(cmd, nil); err == nil {
		t.Fatal("allowed workspace override")
	}
}
