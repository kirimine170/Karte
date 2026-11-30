package decisionlog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"karte/internal/canonical"
)

const MembersPath = ".mdsys/decision-members.json"

var ErrMemberMismatch = errors.New("member_mismatch")

var (
	namespaceName = regexp.MustCompile(`^[a-z][a-z0-9]{0,31}$`)
	nextFormat    = regexp.MustCompile(`^[^%]*%(d|0[1-9][0-9]?d)[^%]*$`)
)

type IDNamespace struct {
	Label      string   `json:"label"`
	Pattern    string   `json:"pattern"`
	NextFormat string   `json:"next_format,omitempty"`
	Reserved   []string `json:"reserved,omitempty"`
}

type Member struct {
	IDs             map[string]string `json:"ids"`
	Name            string            `json:"name"`
	Agents          []string          `json:"agents,omitempty"`
	Aliases         []string          `json:"aliases,omitempty"`
	Kind            string            `json:"kind"`
	UsualBusinesses []string          `json:"usual_businesses,omitempty"`
}

type MemberRef struct {
	Namespace string `json:"namespace"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	Kind      string `json:"kind,omitempty"`
}

func (ref MemberRef) validate() error {
	if ref.ID == "" && ref.Namespace == "" && ref.Kind == "" {
		if ref.Name != "" && utf8.RuneCountInString(ref.Name) <= 128 {
			return nil
		}
	} else if namespaceName.MatchString(ref.Namespace) && validMemberID(ref.Namespace, ref.ID) && validLabel(ref.Name) && validMemberKind(ref.Kind) {
		return nil
	}
	return fmt.Errorf("invalid decision member reference")
}

func validMemberKind(kind string) bool { return kind == "bot" || kind == "person" }

func validMemberID(namespace, id string) bool {
	return id != "" && strings.TrimSpace(id) == id && len("member:"+namespace+":")+utf8.RuneCountInString(id) <= 128 &&
		!strings.ContainsAny(id, "\r\n\x00")
}

type Registry struct {
	Version    string                 `json:"schema_version"`
	Namespaces map[string]IDNamespace `json:"id_namespaces"`
	Default    string                 `json:"default_namespace"`
	Businesses map[string]string      `json:"business_namespaces,omitempty"`
	Members    []Member               `json:"members"`
}

func LoadMembers(w *canonical.Writer) (Registry, error) {
	data, err := w.ReadLimit(MembersPath, 1024*1024)
	if errors.Is(err, os.ErrNotExist) {
		return Registry{Version: Version2, Default: "employee", Members: []Member{}, Namespaces: map[string]IDNamespace{
			"employee": {Label: "社員ID", Pattern: `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`},
			"teikoku":  {Label: "帝国ID", Pattern: `^KT-[0-9]{4}$`, NextFormat: "KT-%04d"},
		}}, nil
	}
	if err != nil {
		return Registry{}, err
	}
	return ParseMembers(data)
}

func ParseMembers(data []byte) (Registry, error) {
	var registry Registry
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&registry); err != nil {
		return Registry{}, err
	}
	if decoder.Decode(new(any)) != io.EOF {
		return Registry{}, fmt.Errorf("invalid member registry JSON")
	}
	if err := registry.validate(); err != nil {
		return Registry{}, err
	}
	return registry, nil
}

func (r Registry) validate() error {
	if r.Version != Version2 || r.Namespaces[r.Default].Pattern == "" || r.Members == nil {
		return fmt.Errorf("invalid member registry")
	}
	patterns := make(map[string]*regexp.Regexp)
	for name, ns := range r.Namespaces {
		pattern, err := regexp.Compile(ns.Pattern)
		if err != nil || ns.Pattern == "" || !namespaceName.MatchString(name) || !validLabel(ns.Label) ||
			(ns.NextFormat != "" && !nextFormat.MatchString(ns.NextFormat)) || len(ns.Reserved) > 64 {
			return fmt.Errorf("invalid member ID namespace")
		}
		for _, id := range ns.Reserved {
			if !pattern.MatchString(id) {
				return fmt.Errorf("invalid reserved member ID")
			}
		}
		patterns[name] = pattern
	}
	for business, namespace := range r.Businesses {
		if !businessPattern.MatchString(business) || patterns[namespace] == nil {
			return fmt.Errorf("invalid member namespace for business")
		}
	}
	ids := make(map[[2]string]bool)
	names := make(map[string]bool)
	agents := make(map[string]bool)
	for _, member := range r.Members {
		if len(member.IDs) == 0 || !validMemberKind(member.Kind) {
			return fmt.Errorf("member requires an ID and a valid kind")
		}
		for _, agent := range member.Agents {
			base := BaseAgent(agent)
			if base == "" || base == agent || agents[agent] {
				return fmt.Errorf("invalid or duplicate member agent")
			}
			agents[agent] = true
		}
		for ns, id := range member.IDs {
			key := [2]string{ns, id}
			if pattern := patterns[ns]; pattern == nil || !validMemberID(ns, id) || !pattern.MatchString(id) || ids[key] {
				return fmt.Errorf("invalid or duplicate member ID")
			}
			ids[key] = true
		}
		for _, name := range append([]string{member.Name}, member.Aliases...) {
			key := memberName(name)
			if !validLabel(name) || key == "" || names[key] {
				return fmt.Errorf("invalid or duplicate member name or alias")
			}
			names[key] = true
		}
		for _, business := range member.UsualBusinesses {
			if !businessPattern.MatchString(business) {
				return fmt.Errorf("invalid usual business for member")
			}
		}
	}
	return nil
}

func memberName(name string) string { return strings.TrimSpace(normalizeName(name)) }

func (r Registry) primaryNamespace(business string) string {
	if primary := r.Businesses[business]; primary != "" {
		return primary
	}
	return r.Default
}

// AgentMember checks the submitted identity against the registry entry for a named agent.
func (r Registry) AgentMember(actor string, input *string, primary string) (string, string, error) {
	base := BaseAgent(actor)
	if base != "" && base != actor {
		for i, member := range r.Members {
			if !slices.Contains(member.Agents, actor) {
				continue
			}
			if input != nil && r.findMember(strings.TrimSpace(*input), primary) != i {
				return "", "", ErrMemberMismatch
			}
			// A qualified ID resolves to this member even if a name collides with another ID.
			ns := slices.Sorted(maps.Keys(member.IDs))[0]
			return ns + ":" + member.IDs[ns], Verified, nil
		}
	}
	if input == nil {
		return "", SelfDeclared, nil
	}
	return *input, SelfDeclared, nil
}

func (r Registry) Resolve(input, business string) (MemberRef, []string) {
	input = strings.TrimSpace(input)
	primary := r.primaryNamespace(business)
	match := r.findMember(input, primary)
	if match < 0 {
		count := 0
		for i := range input {
			if count == 128 {
				input = input[:i]
				break
			}
			count++
		}
		return MemberRef{Name: input}, []string{"unknown_member"}
	}
	member := r.Members[match]
	ns := primary
	flags := []string{}
	if member.IDs[ns] == "" {
		flags = append(flags, "missing_id")
		ns = r.Default
		if member.IDs[ns] == "" {
			ns = slices.Sorted(maps.Keys(member.IDs))[0]
		}
	}
	if len(member.UsualBusinesses) > 0 && !slices.Contains(member.UsualBusinesses, business) {
		flags = append(flags, "outside_usual")
	}
	return MemberRef{Namespace: ns, ID: member.IDs[ns], Name: member.Name, Kind: member.Kind}, flags
}

// ReportMember chooses the imperial ID when available, then the default ID.
func (r Registry) ReportMember(input string) MemberRef {
	match := r.findMember(strings.TrimSpace(input), "teikoku")
	if match < 0 {
		return MemberRef{}
	}
	member := r.Members[match]
	namespace, id := r.reportID(member)
	if id != "" {
		for i, other := range r.Members {
			_, otherID := r.reportID(other)
			if i != match && strings.EqualFold(id, otherID) {
				return MemberRef{Name: member.Name}
			}
		}
	}
	return MemberRef{Namespace: namespace, ID: id, Name: member.Name, Kind: member.Kind}
}

func (r Registry) reportID(member Member) (string, string) {
	if id := member.IDs["teikoku"]; id != "" {
		return "teikoku", id
	}
	return r.Default, member.IDs[r.Default]
}

func (r Registry) findMember(input, primary string) int {
	match := -1
	if ns, id, qualified := strings.Cut(input, ":"); qualified && id != "" {
		match = slices.IndexFunc(r.Members, func(m Member) bool { return m.IDs[ns] == id })
	}
	if match < 0 && input != "" {
		for _, ns := range append([]string{primary, r.Default}, slices.Sorted(maps.Keys(r.Namespaces))...) {
			match = slices.IndexFunc(r.Members, func(m Member) bool { return m.IDs[ns] == input })
			if match >= 0 {
				break
			}
		}
	}
	if match < 0 {
		name := memberName(input)
		match = slices.IndexFunc(r.Members, func(m Member) bool {
			return memberName(m.Name) == name || slices.ContainsFunc(m.Aliases, func(alias string) bool { return memberName(alias) == name })
		})
	}
	return match
}

func (r Registry) NextID(name string) (string, error) {
	ns := r.Namespaces[name]
	if ns.NextFormat == "" {
		return "", fmt.Errorf("member namespace has no next ID format")
	}
	pattern, err := regexp.Compile(ns.Pattern)
	if err != nil {
		return "", err
	}
	// Reserved IDs, such as the owner's own ID, are never handed out
	// automatically. They can still be assigned to a member by hand.
	used := make(map[string]bool, len(r.Members)+len(ns.Reserved))
	for _, id := range ns.Reserved {
		used[id] = true
	}
	for _, member := range r.Members {
		used[member.IDs[name]] = true
	}
	for i := 1; i <= 1_000_000; i++ {
		id := fmt.Sprintf(ns.NextFormat, i)
		if validMemberID(name, id) && pattern.MatchString(id) && !used[id] {
			return id, nil
		}
	}
	return "", fmt.Errorf("no free member ID in the supported number range")
}

func (r Registry) sameMember(a, b MemberRef) bool {
	if a.ID == "" && b.ID == "" {
		return memberName(a.Name) == memberName(b.Name)
	}
	if a.ID == "" || b.ID == "" {
		return false
	}
	if a.ID == b.ID && a.Namespace == b.Namespace {
		return true
	}
	return slices.ContainsFunc(r.Members, func(m Member) bool {
		return m.IDs[a.Namespace] == a.ID && m.IDs[b.Namespace] == b.ID
	})
}
