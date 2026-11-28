/**
 * Wire types for the in-window terminal. Server frames use the VIKI envelope (`v: 2`); their
 * `session_id` is always "" (a terminal is not a chat session). Field rules: ids are canonical
 * lower-case UUIDs; `worktree_id` is a UUID or null; `agent` matches `^[a-z0-9-]{1,32}$`; `cols`
 * is an int 2-500, `rows` an int 1-200; `bytes` is an int in 0..2^53-1; terminal.input's `data`
 * is strict base64 of 1-65,536 bytes. terminal.output's `data` is base64 of at most 32 KiB.
 * `replay` is true on every frame of a replay and false on live output; `reset` is true only on
 * a replay's first frame (a reset frame always has `replay` true), and that first frame's `data`
 * may be empty (nothing to replay).
 */

/** One row of a `terminal.list` reply. `activity` is null until the agent reports a state. */
export interface TerminalRow {
  terminal_id: string;
  workspace_id: string;
  worktree_id: string | null;
  agent: string;
  label: string;
  title: string;
  activity: "working" | "waiting" | "idle" | null;
  failed: boolean;
  exit_code: number | null;
  ended: boolean;
  created_at: string;
  cols: number;
  rows: number;
}

/** One row of a `terminal.agents` reply. */
export interface AgentRow {
  id: string;
  label: string;
  url: string;
  installed: boolean;
}

// --- client to server ---------------------------------------------------------------------------

export type TerminalClientMessage =
  // Also subscribes this client to future terminal.list updates.
  | { type: "terminal.list"; request_id: string }
  | { type: "terminal.agents"; request_id: string }
  | {
      type: "terminal.start";
      request_id: string;
      workspace_id: string;
      worktree_id: string | null;
      agent: string;
      cols: number;
      rows: number;
    }
  | {
      type: "terminal.attach";
      terminal_id: string;
      request_id: string;
      cols: number;
      rows: number;
    }
  | { type: "terminal.detach"; terminal_id: string; request_id: string }
  | { type: "terminal.ack"; terminal_id: string; request_id: string; bytes: number }
  | { type: "terminal.input"; terminal_id: string; data: string }
  | { type: "terminal.resize"; terminal_id: string; cols: number; rows: number }
  | { type: "terminal.close"; terminal_id: string };

// --- server to client ----------------------------------------------------------------------------

export type TerminalFrame =
  | {
      v: 2;
      type: "terminal.list";
      session_id: "";
      generation: string;
      request_id: string;
      seq: number;
      data: { supported: boolean; windows_build: number | null; terminals: TerminalRow[] };
    }
  | {
      v: 2;
      type: "terminal.agents";
      session_id: "";
      generation: string;
      request_id: string;
      seq: number;
      data: { agents: AgentRow[] };
    }
  | {
      v: 2;
      type: "terminal.started";
      session_id: "";
      generation: string;
      request_id: string;
      seq: number;
      data: { terminal_id: string };
    }
  | {
      v: 2;
      type: "terminal.refused";
      session_id: "";
      generation: string;
      request_id: string;
      seq: number;
      data: {
        code:
          | "unsupported_platform"
          | "unknown_workspace"
          | "trust_required"
          | "root_unavailable"
          | "unknown_worktree"
          | "worktree_not_ready"
          | "unknown_agent"
          | "agent_not_found"
          | "unsupported_path"
          | "terminal_limit"
          | "start_failed"
          | "overloaded"
          | "unavailable"
          | "unknown_terminal";
      };
    }
  | {
      v: 2;
      type: "terminal.output";
      session_id: "";
      generation: string;
      request_id: string;
      seq: number;
      data: { terminal_id: string; reset: boolean; replay: boolean; data: string };
    };
