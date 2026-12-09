# ConceptGraph

A local-first, visual concept learning graph with **two-way MCP & multi-agent CLI integration** for **Pi**, **Claude Code**, **Codex**, **Antigravity (Agy)**, and **Ollama / OpenAI-compatible** endpoints.

Instead of getting lost in a long linear chat when diving down rabbit holes (`A → B, C, D → X, Y, Z`), ConceptGraph turns every question and follow-up into an inspectable DAG of concept cards where **wires control the model context**.

```text
[Pi / Claude Code / Codex / Agy] ──(MCP tools, live control)──┐
                                                               ▼
                                               [Local Graph Engine + SQLite]
                                                (DAG Context, Ghost, Split)
                                                               ▲
[React Flow Study Canvas] ◄──(WebSocket live sync)─────────────┘
  └─ Ask / Expand / Split inside any node ──► Local CLI or Ollama/OpenAI
```

## Runner Billing & Auth Model

- **Existing CLI Accounts (`pi`, `claude`, `codex`, `agy`)**: Invokes your locally installed and authenticated CLI directly (`--no-session` / `--ephemeral`) without requiring extra API keys or separate subscriptions.
- **Local Ollama (`openai-compat`, default `http://127.0.0.1:11434/v1`)**: Runs locally for free.
- **Custom Remote API (`openai-compat` with custom Base URL / API Key)**: Billed to the endpoint and API key you configure.

## Key Features

- **Clean Ancestor-Only Context (Zero Sibling Pollution)**: Expanding or asking inside a node sends only its upstream ancestor path (up to 6 hops), never unrelated sibling branches.
- **Will-Send Context Preview**: Inspect the exact ancestor cards, excerpt mode (`Summary` vs `Full Content`), follow-up message count, and estimated token count (`~tok`) before running a prompt.
- **Per-Wire Context Control**: Click any edge on the canvas (or call `set_edge_context_mode` / `unlink_nodes` via MCP) to switch between `Summary`, `Full Content`, or `Exclude`, or disconnect a wire while keeping both concept cards.
- **Stale Detection & Previous-Answer Comparison**: Editing a parent concept marks downstream cards with `Upstream Changed` (using SHA-256 fingerprints of the compiled prompt text—dragging cards never triggers false staleness). Regenerating saves `previousContent` so you can toggle between **Current Answer** and **Compare Previous**.
- **Hybrid Auto-Decomposition (`Ghost` + `Split` + `Merge`)**:
  - Answers automatically suggest unexplored **Ghost** child cards via a trailing `concept-graph-meta` block—click **Explore & Learn** to expand them on demand.
  - Highlight any phrase in a note to branch directly from that selection.
  - Use **Split** to decompose dense cards or long Q&A threads into atomic child concepts, or multi-select cards to **Merge Summary**.
- **Two-Way MCP Integration (14 Tools)**: Any external agent can read, create, branch, split, unlink, or export your study map over stdio MCP while open browser canvases update live over WebSocket.
- **Obsidian-Compatible Markdown Export**: Export any map with progress checkboxes, a Mermaid flowchart, and `[[wikilinks]]`.

## Quick Start

Requires **Node.js 22+** (uses built-in `node:sqlite`) and **pnpm**.

```bash
git clone https://github.com/Puer-Hyun/concept-graph.git
cd concept-graph
pnpm install
pnpm build
pnpm start
```

Open `http://127.0.0.1:4310` in your browser (for hot-reload dev mode, run `pnpm dev`).

## Connecting External Agents (MCP)

Print the exact MCP registration commands for Pi, Claude Code, Codex, and Antigravity (Agy):

```bash
pnpm setup-agents
```

Or register all installed CLIs automatically:

```bash
pnpm setup-agents -- --apply
```

Once connected, you can ask any of those agents while working in any folder:

> *"Explain Unary Execute and break down its derived concepts into ConceptGraph using `create_node` and `branch_concepts`."*

### Exposed MCP Tools (14)

| Tool | Purpose |
|---|---|
| `list_graphs` / `create_graph` / `get_graph` | List, create, or inspect study maps |
| `get_node_context` / `preview_node_context` | Inspect clean ancestor path or preview exact compiled prompt & tokens |
| `create_node` / `update_node` / `delete_node` | Create, edit, or remove concept cards (with optional Ghost subconcepts) |
| `branch_concepts` | Batch-add multiple derived child concepts under a parent node |
| `split_node` | Decompose a dense node into atomic child cards (`splits` edges) |
| `link_nodes` / `unlink_nodes` | Connect nodes or remove a wire while keeping both nodes |
| `set_edge_context_mode` | Set wire context behavior (`summary`, `full`, or `exclude`) |
| `export_markdown` | Export a map as structured Markdown + Mermaid |

## Optional: Run Always in the Background on macOS (LaunchAgent)

To keep `http://127.0.0.1:4310` available across all projects without running `pnpm start` manually, save a `LaunchAgent` plist at `~/Library/LaunchAgents/com.concept-graph.server.plist` pointing `/opt/homebrew/bin/node` to `/path/to/concept-graph/dist/server/cli.js serve --port 4310 --host 127.0.0.1`, then load it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.concept-graph.server.plist
```

## Storage & Testing

- Default SQLite database: `~/.concept-graph/concept-graph.db` (override via `CONCEPT_GRAPH_DB`)
- Run typecheck, build, and test suite:

```bash
pnpm typecheck
pnpm test
```

## License

[MIT](./LICENSE)
