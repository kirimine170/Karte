// karte-mcp is the STDIO entrypoint for the read-only Karte context MCP
// facade. It is designed to be registered in a Codex config as:
//
//	[mcp_servers.karte]
//	command = "karte-mcp"
//	env.KARTE_DATA_DIR = "/absolute/path/to/codex-dedicated-root"
//
// The process refuses to start unless the environment variable points at a
// directory that carries both .mdsys/context/v1/policy.json and
// .mdsys/context/v1/mcp-scope.json, and the policy grants the actor named in
// the scope marker both search and read. This keeps the adapter from
// silently binding to a shared local-only root.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"

	"karte/internal/contextcore"
	"karte/internal/contextcore/mcp"
	"karte/internal/decisionlog"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

func run(args []string, stdin io.Reader, stdout io.Writer, stderr io.Writer) int {
	flags := flag.NewFlagSet("karte-mcp", flag.ContinueOnError)
	flags.SetOutput(stderr)
	check := flags.Bool("check", false, "Validate the environment and exit without serving.")
	revoke := flags.String("revoke-decision-token", "", "Revoke the token for one agent recipient.")
	issue := flags.String("issue-decision-token", "", "Issue or rotate the token for an agent recipient.")
	httpAddress := flags.String("agent-http", "", "Serve the authenticated agent MCP on a loopback address.")
	logMeta := flags.Bool("log-request-meta", false, "Log authenticated HTTP request metadata without header values.")
	sharedContext := flags.Bool("shared-context", false, "Explicitly include policy-authorized canonical Markdown in authenticated agent MCP tools.")
	acceptDecision := flags.String("accept-decision", "", "Accept a single pending decision locally and print its receipt.")
	shareDecision := flags.String("share-decision-with", "", "Share the accepted decision with one policy-authorized agent.")
	var decisions decisionCLI
	decisions.register(flags)
	if err := flags.Parse(args); err != nil {
		return 2
	}

	dataDir := os.Getenv("KARTE_DATA_DIR")
	if code, handled := decisions.run(flags, dataDir, stdout, stderr); handled {
		return code
	}
	if *logMeta && *httpAddress == "" {
		fmt.Fprintln(stderr, "karte-mcp: --log-request-meta requires --agent-http")
		return 2
	}
	localReview := false
	tokenCommand := false
	flags.Visit(func(option *flag.Flag) {
		if option.Name == "accept-decision" || option.Name == "share-decision-with" {
			localReview = true
		}
		if option.Name == "issue-decision-token" || option.Name == "revoke-decision-token" {
			tokenCommand = true
		}
	})
	if localReview {
		if dataDir == "" || *acceptDecision == "" || *httpAddress != "" || tokenCommand || *check || *sharedContext || flags.NArg() != 0 {
			fmt.Fprintln(stderr, "karte-mcp: use --accept-decision separately with an explicit KARTE_DATA_DIR")
			return 2
		}
		receipt, err := contextcore.AcceptPendingDecision(dataDir, *acceptDecision, *shareDecision)
		if err == nil {
			err = json.NewEncoder(stdout).Encode(receipt)
		}
		if err != nil {
			fmt.Fprintf(stderr, "karte-mcp: %v\n", err)
			return 1
		}
		return 0
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if tokenCommand {
		if dataDir == "" || flags.NFlag() != 1 || flags.NArg() != 0 || (*issue == "" && *revoke == "") {
			fmt.Fprintln(stderr, "karte-mcp: run token commands separately with an explicit KARTE_DATA_DIR")
			return 2
		}
		if *revoke != "" {
			if err := decisionlog.RevokeAgentToken(dataDir, *revoke); err != nil {
				fmt.Fprintf(stderr, "karte-mcp: could not revoke token: %v\n", err)
				return 1
			}
			return 0
		}
		token, err := decisionlog.IssueAgentToken(dataDir, *issue)
		if err != nil {
			fmt.Fprintf(stderr, "karte-mcp: could not issue token: %v\n", err)
			return 1
		}
		if _, err := fmt.Fprintln(stdout, token); err != nil {
			fmt.Fprintln(stderr, "karte-mcp: could not print token")
			return 1
		}
		return 0
	}
	if *httpAddress != "" {
		options := mcp.AgentHTTPOptions{SharedContext: *sharedContext, LogRequestMeta: *logMeta}
		var err error
		if *check {
			err = mcp.CheckAgentHTTP(dataDir, *httpAddress, options)
		} else {
			err = mcp.ServeAgentHTTP(ctx, dataDir, *httpAddress, options)
		}
		if err != nil {
			fmt.Fprintf(stderr, "karte-mcp: %v\n", err)
			return 1
		}
		return 0
	}
	var server *mcp.Server
	var err error
	if token := os.Getenv("KARTE_DECISION_AGENT_TOKEN"); token != "" {
		if *sharedContext {
			server, err = mcp.NewSharedContextAgentServer(dataDir, token)
		} else {
			server, err = mcp.NewAgentServer(dataDir, token)
		}
	} else if *sharedContext {
		fmt.Fprintln(stderr, "karte-mcp: --shared-context requires --agent-http or KARTE_DECISION_AGENT_TOKEN")
		return 2
	} else {
		server, err = mcp.NewServer(dataDir)
	}
	if err != nil {
		fmt.Fprintf(stderr, "karte-mcp: %v\n", err)
		return 1
	}
	if *check {
		fmt.Fprintln(stdout, server.Summary())
		return 0
	}

	if err := server.Run(ctx, stdin, stdout); err != nil && ctx.Err() == nil {
		fmt.Fprintf(stderr, "karte-mcp: %v\n", err)
		return 1
	}
	return 0
}
