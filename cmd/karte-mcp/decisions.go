package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"strings"
	"time"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
)

type decisionCLI struct {
	next     string
	list     bool
	business string
	approve  string
	reject   string
	note     string
	revoke   string
	member   string
	bot      string
}

func (c *decisionCLI) register(flags *flag.FlagSet) {
	flags.StringVar(&c.next, "next-member-id", "", "Print the next available ID for a member namespace.")
	flags.BoolVar(&c.list, "list-unapproved", false, "List active decisions awaiting approval.")
	flags.StringVar(&c.business, "business", "", "Filter --list-unapproved by business ID.")
	flags.StringVar(&c.approve, "approve-decision", "", "Approve this decision and any additional IDs.")
	flags.StringVar(&c.reject, "reject-decision", "", "Reject and withdraw a decision.")
	flags.StringVar(&c.note, "note", "", "Supply the reason for rejecting a decision.")
	flags.StringVar(&c.revoke, "revoke-approval", "", "Return a decision to unapproved.")
	flags.StringVar(&c.member, "set-decision-member", "", "Correct the proposer of a decision. Pass the member as the next argument.")
	flags.StringVar(&c.bot, "set-decision-bot", "", "Alias for --set-decision-member.")
}

func (c decisionCLI) run(flags *flag.FlagSet, root string, stdout, stderr io.Writer) (int, bool) {
	var command string
	var commands, others int
	var businessSet, noteSet bool
	flags.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "next-member-id", "list-unapproved", "approve-decision", "reject-decision", "revoke-approval", "set-decision-member", "set-decision-bot":
			command = f.Name
			commands++
		case "business":
			businessSet = true
		case "note":
			noteSet = true
		default:
			others++
		}
	})
	if commands == 0 && !businessSet && !noteSet {
		return 0, false
	}
	if strings.TrimSpace(root) == "" || commands != 1 || others != 0 ||
		(businessSet && (command != "list-unapproved" || c.business == "")) ||
		(noteSet && command != "reject-decision") {
		fmt.Fprintln(stderr, "karte-mcp: use one decision command with an explicit KARTE_DATA_DIR")
		return 2, true
	}
	args := flags.Args()
	var event string
	var ids []string
	var member string
	switch command {
	case "next-member-id":
		if c.next == "" || len(args) != 0 {
			return decisionUsage(stderr, "--next-member-id NAMESPACE")
		}
	case "list-unapproved":
		if !c.list || len(args) != 0 {
			return decisionUsage(stderr, "--list-unapproved [--business ID]")
		}
	case "approve-decision":
		event, ids = "approved", append([]string{c.approve}, args...)
	case "reject-decision":
		if strings.TrimSpace(c.note) == "" || len(args) != 0 {
			return decisionUsage(stderr, "--reject-decision ID --note TEXT")
		}
		event, ids = "rejected", []string{c.reject}
	case "revoke-approval":
		if len(args) != 0 {
			return decisionUsage(stderr, "--revoke-approval ID")
		}
		event, ids = "approval_revoked", []string{c.revoke}
	case "set-decision-member", "set-decision-bot":
		if len(args) != 1 || strings.TrimSpace(args[0]) == "" {
			return decisionUsage(stderr, "--"+command+" ID MEMBER")
		}
		id := c.member
		if command == "set-decision-bot" {
			id = c.bot
		}
		event, ids, member = "member_corrected", []string{id}, args[0]
	}
	for _, id := range ids {
		if !decisionlog.ValidID(id) {
			return decisionUsage(stderr, "a valid decision ID is required")
		}
	}
	err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		if command == "next-member-id" {
			registry, err := decisionlog.LoadMembers(w)
			if err != nil {
				return err
			}
			id, err := registry.NextID(c.next)
			if err != nil {
				return err
			}
			_, err = fmt.Fprintln(stdout, id)
			return err
		}
		policy, err := contextcore.LoadPolicy(root)
		if err != nil {
			return err
		}
		authorize, err := contextcore.LocalDecisionReview(policy)
		if err != nil {
			return err
		}
		if command == "list-unapproved" {
			result, err := decisionlog.ListUnapproved(w, c.business, authorize)
			if err != nil {
				return err
			}
			return json.NewEncoder(stdout).Encode(result)
		}
		for _, id := range ids {
			if _, err := decisionlog.ReviewDecision(w, id, event, c.note, member, time.Now(), authorize); err != nil {
				return fmt.Errorf("%s: %w", id, err)
			}
		}
		return nil
	})
	if err != nil {
		fmt.Fprintf(stderr, "karte-mcp: %v\n", err)
		return 1, true
	}
	return 0, true
}

func decisionUsage(stderr io.Writer, usage string) (int, bool) {
	fmt.Fprintln(stderr, "karte-mcp: "+usage)
	return 2, true
}
