package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/linkeddocs"
)

func init() {
	linked := &cobra.Command{Use: "linked", Short: "Read this workspace's linked Desktop Docs on this machine"}
	linked.AddCommand(
		&cobra.Command{Use: "list [folder-id] [directory]", Short: "List linked sources or their documentation entries as JSON", Args: cobra.MaximumNArgs(2), RunE: runDocLinked},
		&cobra.Command{Use: "read <folder-id> <path>", Short: "Read a linked document and its source as JSON", Args: exactArgs(2), RunE: runDocLinked},
		&cobra.Command{Use: "search <folder-id> <query> [directory]", Short: "Find matching document paths and text. Narrow the directory if partial is true.", Args: cobra.RangeArgs(2, 3), RunE: runDocLinked},
	)
	docCmd.AddCommand(linked)
}

func runDocLinked(cmd *cobra.Command, args []string) error {
	ws, err := requireWorkspaceID(cmd)
	if err != nil {
		return err
	}
	var dir string
	if inDaemonManagedExecutionContext() {
		dir = os.Getenv(linkeddocs.TaskDirEnv)
		if ws != os.Getenv("MULTICA_WORKSPACE_ID") || (dir != "" && (!filepath.IsAbs(dir) || filepath.Base(dir) != ws)) {
			return errors.New("linked Docs are scoped to the current task workspace")
		}
	} else {
		dir = linkeddocs.DesktopDir(ws)
	}
	out := json.NewEncoder(cmd.OutOrStdout())
	if len(args) == 0 {
		list, err := linkeddocs.List(dir)
		if err != nil {
			return err
		}
		return out.Encode(list)
	}
	f, err := linkeddocs.Load(dir, args[0])
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(cmd.Context(), 30*time.Second)
	defer cancel()
	if cmd.Name() == "search" {
		start := ""
		if len(args) > 2 {
			start = args[2]
		}
		result, err := f.Search(ctx, args[1], start)
		if err != nil {
			return err
		}
		return out.Encode(result)
	}
	p := ""
	if len(args) > 1 {
		p = args[1]
	}
	page, err := f.Open(ctx, p, cmd.Name() == "list")
	if err != nil {
		return err
	}
	return out.Encode(page)
}
