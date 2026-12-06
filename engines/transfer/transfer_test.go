package main

import (
	"context"
	"os"
	"testing"

	"github.com/schollz/croc/v11/src/croc"
	"github.com/schollz/croc/v11/src/pakekey"
	"github.com/schollz/croc/v11/src/tailcattransport"
)

func TestPromptRejectsUnsafeOffersAndAllOtherQuestions(t *testing.T) {
	req := validRequest(t)
	valid := func() croc.Question {
		return croc.Question{Kind: croc.QuestionAccept, Files: []croc.FileInfo{{Name: req.Name, Size: req.Size, FolderRemote: ".", Mode: 0o600}}}
	}
	cases := []struct {
		name   string
		change func(*croc.Question)
	}{
		{"empty offer", func(q *croc.Question) { q.Files = nil }},
		{"extra file", func(q *croc.Question) { q.Files = append(q.Files, q.Files[0]) }},
		{"different name", func(q *croc.Question) { q.Files[0].Name = "other.bin" }},
		{"different size", func(q *croc.Question) { q.Files[0].Size++ }},
		{"subdirectory", func(q *croc.Question) { q.Files[0].FolderRemote = "folder" }},
		{"directory", func(q *croc.Question) { q.Files[0].Mode = os.ModeDir | 0o700 }},
		{"symlink mode", func(q *croc.Question) { q.Files[0].Mode = os.ModeSymlink | 0o700 }},
		{"symlink target", func(q *croc.Question) { q.Files[0].Symlink = "report.bin" }},
		{"temporary archive", func(q *croc.Question) { q.Files[0].TempFile = true }},
		{"empty directory", func(q *croc.Question) { q.EmptyFolders = 1 }},
		{"overwrite", func(q *croc.Question) { q.Kind = croc.QuestionOverwrite }},
		{"sender confirmation", func(q *croc.Question) { q.Kind = croc.QuestionSend }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			q := valid()
			tc.change(&q)
			if accepted, _ := acceptQuestion(req, context.Background(), q); accepted {
				t.Fatal("accepted unsafe offer or extra question")
			}
		})
	}
	if accepted, err := acceptQuestion(req, context.Background(), valid()); !accepted || err != nil {
		t.Fatal("rejected expected plain file")
	}
	req.Mode = "send"
	if accepted, _ := acceptQuestion(req, context.Background(), valid()); accepted {
		t.Fatal("sender accepted a receive question")
	}
}

func TestPromptHonorsCancellation(t *testing.T) {
	req := validRequest(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	accepted, err := acceptQuestion(req, ctx, croc.Question{Kind: croc.QuestionAccept,
		Files: []croc.FileInfo{{Name: req.Name, Size: req.Size, FolderRemote: ".", Mode: 0o600}}})
	if accepted || err != context.Canceled {
		t.Fatal("cancelled offer was accepted")
	}
}

func TestOptionsKeepBothDirectionsOnTheConfiguredRelay(t *testing.T) {
	req := validRequest(t)
	opts := transferOptions(req)
	if opts.IP != req.Relay.Address || !opts.OnlyLocal || !opts.DisableLocal || opts.OutDir != req.Path ||
		opts.RelayAddress6 != "" || opts.Transport != croc.TransportAuto || opts.Prompt == nil || opts.Overwrite || opts.Rename ||
		opts.SharedSecret != req.Secret || opts.RelayPassword != req.Relay.Password || opts.Curve != pakekey.DefaultCurve {
		t.Fatal("receiver can discover peers, choose another transport, overwrite, or bypass the manifest check")
	}
	req.Mode = "send"
	opts = transferOptions(req)
	if !opts.IsSender || !opts.DisableLocal || opts.OnlyLocal || opts.Transport != croc.TransportRelay ||
		opts.RelayAddress != req.Relay.Address || opts.RelayAddress6 != "" || !opts.DisableClipboard || opts.HashAlgorithm != "xxhash" {
		t.Fatal("sender can use another relay, local listener, clipboard, or transport")
	}
}

func TestBuildExcludesTailcat(t *testing.T) {
	if tailcattransport.Available() {
		t.Fatal("build and test this engine with -tags croc_no_tailcat")
	}
}
