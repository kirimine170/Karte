package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"strings"
	"time"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
	"karte/internal/ephyoutbox"
)

// NewSharedContextAgentServer is an explicit opt-in. Existing agent tokens,
// per-actor Context Policy and decision recipient visibility are reused.
// Unlike decision-only NewAgentServer, this mode includes canonical Markdown.
func NewSharedContextAgentServer(dataDir, token string) (*Server, error) {
	server, err := NewAgentServer(dataDir, token)
	if err != nil {
		return nil, err
	}
	server.service = server.service.WithSharedContextRecipient(server.scope.Actor)
	server.sharedContext = true
	return server, nil
}

func NewAgentServer(dataDir, token string) (*Server, error) {
	if strings.TrimSpace(dataDir) == "" {
		return nil, errors.New("KARTE_DATA_DIR must be set explicitly")
	}
	service, err := contextcore.NewService(dataDir)
	if err != nil {
		return nil, err
	}
	agent, err := decisionlog.AuthenticateAgent(dataDir, token)
	if err != nil {
		return nil, decisionlog.ErrAgentUnauthorized
	}
	server := &Server{
		service:  service.WithDecisionRecipient(agent),
		dataRoot: dataDir, agentToken: token, scope: contextcore.MCPScope{Actor: agent},
	}
	policy, err := loadCurrentPolicy(dataDir)
	if err != nil {
		return nil, decisionlog.ErrAgentUnauthorized
	}
	grant, ok := policy.ActorGrant(agent)
	if !ok {
		return nil, decisionlog.ErrAgentUnauthorized
	}
	server.policy = policy
	for _, capability := range grant.Capabilities {
		server.scope.Capabilities = append(server.scope.Capabilities, string(capability))
	}
	return server, nil
}

func (s *Server) agentScope(policy contextcore.Policy) (contextcore.MCPScope, contextcore.Policy, error) {
	agent, err := decisionlog.AuthenticateAgent(s.dataRoot, s.agentToken)
	if err != nil || agent != s.scope.Actor {
		return contextcore.MCPScope{}, contextcore.Policy{}, decisionlog.ErrAgentUnauthorized
	}
	if _, ok := policy.ActorGrant(agent); !ok {
		return contextcore.MCPScope{}, contextcore.Policy{}, decisionlog.ErrAgentUnauthorized
	}
	return s.scope, policy, nil
}

func proposalTool() map[string]any {
	return map[string]any{
		"name":        "karte_propose_decision",
		"annotations": map[string]any{"readOnlyHint": false, "destructiveHint": false, "openWorldHint": false},
		"description": "Submit a private decision proposal for human review.",
		"inputSchema": map[string]any{
			"type": "object", "additionalProperties": false,
			"required": []string{"business", "date", "content", "source"},
			"properties": map[string]any{
				"member":   map[string]any{"type": "string", "minLength": 1},
				"business": map[string]any{"type": "string"},
				"date":     map[string]any{"type": "string", "format": "date"},
				"content":  map[string]any{"type": "string", "maxLength": 4000},
				"source": map[string]any{
					"type": "object", "additionalProperties": false, "required": []string{"url", "sha256"},
					"properties": map[string]any{
						"url":    map[string]any{"type": "string", "format": "uri"},
						"sha256": map[string]any{"type": "string", "pattern": "^[a-f0-9]{64}$"},
					},
				},
			},
		},
	}
}

func (s *Server) proposeDecision(raw json.RawMessage) (any, error) {
	requestID := newRequestID()
	var input decisionlog.AgentProposal
	if err := decodeDecisionArgs(raw, &input); err != nil {
		return nil, s.rejectInvalidArguments(requestID, "propose", errors.New("invalid decision proposal arguments"))
	}
	scope, policy, err := s.currentScope()
	if err != nil {
		return nil, s.rejectInvalidArguments(requestID, "propose", err)
	}
	actor := contextcore.Actor{Type: "tool", ID: scope.Actor}
	store, err := ephyoutbox.NewStore(s.dataRoot)
	if err != nil {
		return nil, err
	}
	err = canonical.WithWriter(s.dataRoot, func(w *canonical.Writer) error {
		settings, err := decisionlog.LoadSettings(w)
		if err != nil {
			return err
		}
		record, err := input.Draft(settings, time.Now())
		if err != nil {
			return err
		}
		grant, err := policy.Authorize(actor, contextcore.CapabilityPropose, contextcore.Resource{
			Project: record.Business, Kind: "decision", Sensitivity: decisionlog.Internal,
			Tags: []string{"decision-log", "decision:open"}, ProvenanceTypes: []string{"meeting-summary"},
		})
		if err != nil || !grant.Allowed {
			return decisionlog.ErrAgentUnauthorized
		}
		if input.Member != nil || decisionlog.BaseAgent(actor.ID) != actor.ID {
			registry, err := decisionlog.LoadMembers(w)
			if err != nil {
				return err
			}
			record, err = registry.AttributeProposal(record, actor.ID, input.Member)
			if err != nil {
				return err
			}
		}
		return decisionlog.QueueAgentProposal(w, store, record, actor.ID)
	})
	if err != nil {
		status, code := "error", "proposal_failed"
		if errors.Is(err, decisionlog.ErrAgentUnauthorized) {
			status, code = "denied", "unauthorized"
		} else if errors.Is(err, decisionlog.ErrMemberMismatch) {
			status, code = "denied", "member_mismatch"
			err = &toolError{Code: code}
		}
		if auditErr := contextcore.RecordAudit(s.dataRoot, requestID, actor, "propose", status, 0, code); auditErr != nil {
			return nil, errors.Join(err, auditErr)
		}
		return nil, err
	}
	if err := contextcore.RecordAudit(s.dataRoot, requestID, actor, "propose", "ok", 1, ""); err != nil {
		return nil, err
	}
	return map[string]bool{"queued": true}, nil
}

func agentHTTPHandler(dataDir string) http.Handler {
	return agentHTTPHandlerWithContext(dataDir, false)
}

// agentHTTPHandlerWithContext always authenticates before MCP negotiation.
// A loopback-only listener is enforced in ServeSharedContextAgents.
func agentHTTPHandlerWithContext(dataDir string, sharedContext bool) http.Handler {
	return agentHandler(dataDir, AgentHTTPOptions{SharedContext: sharedContext})
}

type AgentHTTPOptions struct {
	SharedContext  bool
	LogRequestMeta bool
}

func agentHandler(dataDir string, options AgentHTTPOptions) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.URL.Path != "/mcp" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Origin") != "" {
			http.Error(w, "Origin is not allowed", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		headers := r.Header.Values("Authorization")
		var token string
		if len(headers) == 1 {
			scheme, value, found := strings.Cut(headers[0], " ")
			if found && strings.EqualFold(scheme, "Bearer") {
				token = value
			}
		}
		var server *Server
		var err error
		if options.SharedContext {
			server, err = NewSharedContextAgentServer(dataDir, token)
		} else {
			server, err = NewAgentServer(dataDir, token)
		}
		if err != nil {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		version := r.Header.Get("MCP-Protocol-Version")
		mediaType, _, mediaErr := mime.ParseMediaType(r.Header.Get("Content-Type"))
		var errorStatus int
		var errorText string
		switch {
		case version != "" && version != protocolVersion && version != earlierProtocolVersion:
			errorStatus, errorText = http.StatusBadRequest, "Unsupported MCP protocol version"
		case mediaErr != nil || mediaType != "application/json":
			errorStatus, errorText = http.StatusUnsupportedMediaType, "Expected application/json"
		}
		var input []byte
		var bodyErr error
		if errorStatus == 0 {
			input, bodyErr = io.ReadAll(http.MaxBytesReader(w, r.Body, maxFrameBytes))
		}
		if options.LogRequestMeta {
			if err := logRequestMeta(dataDir, r.Header, input); err != nil {
				http.Error(w, "Request metadata unavailable", http.StatusInternalServerError)
				return
			}
		}
		if errorStatus != 0 {
			http.Error(w, errorText, errorStatus)
			return
		}
		if bodyErr != nil {
			http.Error(w, "Invalid request body", http.StatusBadRequest)
			return
		}
		var response bytes.Buffer
		if err := server.dispatch(json.NewEncoder(&response), string(input)); err != nil {
			http.Error(w, "MCP processing failed", http.StatusInternalServerError)
			return
		}
		if response.Len() == 0 {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = response.WriteTo(w)
	})
}

func ServeAgents(ctx context.Context, dataDir, address string) error {
	return ServeAgentHTTP(ctx, dataDir, address, AgentHTTPOptions{})
}

// ServeSharedContextAgents provides the same MCP tools over HTTP but also
// includes policy-authorized canonical Markdown. It never binds publicly.
func ServeSharedContextAgents(ctx context.Context, dataDir, address string) error {
	return ServeAgentHTTP(ctx, dataDir, address, AgentHTTPOptions{SharedContext: true})
}

// CheckAgentHTTP validates the workspace and address without opening a listener.
func CheckAgentHTTP(dataDir, address string, options AgentHTTPOptions) error {
	if strings.TrimSpace(dataDir) == "" {
		return errors.New("KARTE_DATA_DIR must be set explicitly")
	}
	if _, err := contextcore.NewService(dataDir); err != nil {
		return err
	}
	host, _, err := net.SplitHostPort(address)
	ip := net.ParseIP(host)
	if err != nil || ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("agent MCP requires an explicit loopback address")
	}
	if options.SharedContext {
		if err := checkSharedAgentPolicy(dataDir); err != nil {
			return err
		}
	}
	return nil
}

func ServeAgentHTTP(ctx context.Context, dataDir, address string, options AgentHTTPOptions) error {
	if err := CheckAgentHTTP(dataDir, address, options); err != nil {
		return err
	}
	listener, err := net.Listen("tcp", address)
	if err != nil {
		return err
	}
	server := &http.Server{
		Handler: agentHandler(dataDir, options), ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 15 * time.Second, WriteTimeout: 45 * time.Second, IdleTimeout: 30 * time.Second,
		MaxHeaderBytes: 16 << 10,
	}
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-ctx.Done():
			_ = server.Close()
		case <-done:
		}
	}()
	err = server.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func checkSharedAgentPolicy(dataDir string) error {
	policy, err := loadCurrentPolicy(dataDir)
	if err != nil {
		return fmt.Errorf("shared context requires a valid Workspace Context Policy: %w", err)
	}
	for actor := range policy.Actors {
		if decisionlog.ValidAgent(actor) {
			return nil
		}
	}
	return errors.New("shared context requires an explicit agent grant in the Workspace Context Policy")
}
