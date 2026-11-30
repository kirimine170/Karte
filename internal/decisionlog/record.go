package decisionlog

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	Version          = "0.1"
	Version2         = "0.2"
	IDPrefix         = "decision-"
	Directory        = "content/.decision-log"
	Decided          = "decided"
	Open             = "open"
	Withdrawn        = "withdrawn"
	Superseded       = "superseded"
	Private          = "private"
	Public           = "public"
	WorkspacePrivate = "workspace-private"
)

var idPattern = regexp.MustCompile(`^decision-[a-f0-9]{64}$`)

var businessPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

type Source struct {
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
}

const (
	Unapproved   = "unapproved"
	Approved     = "approved"
	Rejected     = "rejected"
	SelfDeclared = "self_declared"
	Verified     = "verified"
	Local        = "local"
)

type Approval struct {
	State string `json:"state"`
	At    string `json:"at"`
	By    string `json:"by"`
	Note  string `json:"note"`
}

type Record struct {
	Version                string      `json:"schema_version"`
	ID                     string      `json:"decision_id"`
	Date                   string      `json:"date"`
	Business               string      `json:"business"`
	BusinessLabel          string      `json:"business_label,omitempty"`
	Content                string      `json:"content"`
	Status                 string      `json:"status"`
	Decider                string      `json:"decider"`
	Sources                []Source    `json:"sources"`
	Supersedes             string      `json:"supersedes"`
	ReplacedBy             string      `json:"replaced_by"`
	Confidence             string      `json:"confidence"`
	Visibility             string      `json:"visibility"`
	VisibilityTags         []string    `json:"visibility_tags,omitempty"`
	PublicationRestriction string      `json:"publication_restriction,omitempty"`
	UpdatedAt              string      `json:"updated_at"`
	Title                  string      `json:"title,omitempty"`
	Owner                  *MemberRef  `json:"owner,omitempty"`
	ProposedBy             *MemberRef  `json:"proposed_by,omitempty"`
	Participants           []MemberRef `json:"participants,omitempty"`
	Related                []string    `json:"related,omitempty"`
	Attribution            string      `json:"attribution,omitempty"`
	Approval               *Approval   `json:"approval,omitempty"`
	CreatedAt              string      `json:"created_at,omitempty"`
}

func (r Record) Validate() error {
	if (r.Version != Version && r.Version != Version2) || !ValidID(r.ID) {
		return fmt.Errorf("invalid decision identity")
	}
	if _, err := time.Parse(time.DateOnly, r.Date); err != nil {
		return fmt.Errorf("decision date must use YYYY-MM-DD")
	}
	if _, err := time.Parse(time.RFC3339, r.UpdatedAt); err != nil {
		return fmt.Errorf("decision updated_at must use RFC3339")
	}
	if !businessPattern.MatchString(r.Business) || (r.BusinessLabel != "" && !validLabel(r.BusinessLabel)) || strings.TrimSpace(r.Content) == "" || utf8.RuneCountInString(r.Content) > 4000 {
		return fmt.Errorf("invalid decision business or content")
	}
	if !validLabel(r.Decider) {
		return fmt.Errorf("invalid decision reviewer")
	}
	switch r.Status {
	case Decided, Open, Withdrawn, Superseded:
	default:
		return fmt.Errorf("invalid decision status")
	}
	if (r.Status == Superseded) != (r.ReplacedBy != "") || (r.Status == Open && r.Supersedes != "") {
		return fmt.Errorf("decision status does not match its replacement links")
	}
	for _, id := range []string{r.Supersedes, r.ReplacedBy} {
		if id != "" && (!ValidID(id) || id == r.ID) {
			return fmt.Errorf("invalid decision replacement link")
		}
	}
	switch r.Confidence {
	case "known", "hypothesis", "unverified":
	default:
		return fmt.Errorf("invalid decision confidence")
	}
	if len(r.Sources) == 0 || len(r.Sources) > 64 {
		return fmt.Errorf("a decision requires 1 to 64 sources")
	}
	seen := make(map[string]bool)
	for _, source := range r.Sources {
		if !ValidSourceURL(source.URL) || !ValidID(IDPrefix+source.SHA256) || seen[source.URL] {
			return fmt.Errorf("invalid or duplicate decision source")
		}
		seen[source.URL] = true
	}
	if err := validateVisibilityTags(r.VisibilityTags); err != nil {
		return err
	}
	if r.PublicationRestriction != "" && r.PublicationRestriction != WorkspacePrivate {
		return fmt.Errorf("invalid decision publication restriction")
	}
	switch r.Visibility {
	case Private:
	case Public:
		if r.PublicationRestriction != "" {
			return fmt.Errorf("decision is restricted to the workspace")
		}
	default:
		return fmt.Errorf("invalid decision visibility")
	}
	return r.validateVersion()
}

func (r Record) validateVersion() error {
	if r.Version == Version {
		if r.Title != "" || r.Owner != nil || r.ProposedBy != nil || r.Participants != nil || r.Related != nil ||
			r.Attribution != "" || r.Approval != nil || r.CreatedAt != "" {
			return fmt.Errorf("decision attribution requires version 0.2")
		}
		return nil
	}
	if strings.TrimSpace(r.Title) == "" || utf8.RuneCountInString(r.Title) > 200 || r.Owner == nil || r.ProposedBy == nil ||
		(r.Attribution != SelfDeclared && r.Attribution != Verified && r.Attribution != Local) || r.Approval == nil || len(r.Participants) > 32 || len(r.Related) > 32 {
		return fmt.Errorf("invalid version 0.2 decision fields")
	}
	if r.Attribution == Verified && r.ProposedBy.ID == "" {
		return fmt.Errorf("verified attribution requires a member ID")
	}
	if _, err := time.Parse(time.RFC3339, r.CreatedAt); err != nil {
		return fmt.Errorf("decision created_at must use RFC3339")
	}
	for _, member := range append([]MemberRef{*r.Owner, *r.ProposedBy}, r.Participants...) {
		if err := member.validate(); err != nil {
			return err
		}
	}
	for _, link := range r.Related {
		if strings.TrimSpace(link) != link || link == "" || utf8.RuneCountInString(link) > 256 ||
			strings.ContainsAny(link, "\r\n\x00") || (strings.Contains(link, "://") && !ValidSourceURL(link)) {
			return fmt.Errorf("invalid related decision reference")
		}
	}
	return r.Approval.validate()
}

func (a Approval) validate() error {
	switch a.State {
	case Unapproved, Approved, Rejected:
	default:
		return fmt.Errorf("invalid decision approval state")
	}
	if a.At != "" {
		if _, err := time.Parse(time.RFC3339, a.At); err != nil {
			return fmt.Errorf("decision approval time must use RFC3339")
		}
	}
	if (a.By != "" && !validLabel(a.By)) || utf8.RuneCountInString(a.Note) > 1000 {
		return fmt.Errorf("invalid decision approval reviewer or note")
	}
	return nil
}

func ValidID(id string) bool { return idPattern.MatchString(id) }

func ValidSourceURL(value string) bool {
	u, err := url.Parse(value)
	return err == nil && len(value) <= 2048 && u.Scheme == "https" && u.Hostname() != "" && u.User == nil
}

func (r Record) DisplayBusiness() string {
	if r.BusinessLabel != "" {
		return r.BusinessLabel
	}
	return r.Business
}

func StatusLabel(status string) string {
	return map[string]string{Open: "未決", Decided: "決定", Withdrawn: "撤回", Superseded: "置換"}[status]
}
