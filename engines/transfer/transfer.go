package main

import (
	"context"
	"os"
	"path/filepath"

	"github.com/schollz/croc/v11/src/croc"
	"github.com/schollz/croc/v11/src/pakekey"
)

func transferOptions(req request) croc.Options {
	opts := croc.Options{
		IsSender: req.Mode == "send", SharedSecret: req.Secret, RelayPassword: req.Relay.Password,
		DisableLocal: true, DisableClipboard: true, IgnoreStdin: true, NoUpdateCheck: true,
		Quiet: true, Curve: pakekey.DefaultCurve, HashAlgorithm: "xxhash",
		Prompt: func(ctx context.Context, question croc.Question) (bool, error) {
			return acceptQuestion(req, ctx, question)
		},
	}
	if opts.IsSender {
		opts.RelayAddress, opts.Transport = req.Relay.Address, croc.TransportRelay
	} else {
		opts.IP, opts.OnlyLocal, opts.OutDir, opts.Transport = req.Relay.Address, true, req.Path, croc.TransportAuto
	}
	return opts
}

func acceptQuestion(req request, ctx context.Context, question croc.Question) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if req.Mode != "receive" || question.Kind != croc.QuestionAccept || len(question.Files) != 1 || question.EmptyFolders != 0 {
		return false, nil
	}
	file := question.Files[0]
	return file.Name == req.Name && file.Size == req.Size && file.FolderRemote == "." &&
		file.Mode.IsRegular() && file.Symlink == "" && !file.TempFile, nil
}

func runTransfer(ctx context.Context, req request) error {
	client, err := croc.NewCtx(ctx, transferOptions(req))
	if err != nil {
		return err
	}
	defer client.Cancel()
	if req.Mode == "receive" {
		return client.Receive()
	}
	info, err := os.Lstat(req.Path)
	if err != nil || !info.Mode().IsRegular() || isReparsePoint(info) || info.Size() != req.Size {
		return errInvalidRequest
	}
	return client.Send([]croc.FileInfo{{
		Name: req.Name, FolderRemote: ".", FolderSource: filepath.Dir(req.Path),
		Size: info.Size(), ModTime: info.ModTime(), Mode: info.Mode(),
	}}, nil, 0)
}
