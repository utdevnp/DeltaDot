<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/utdevnp/DeltaDot/main/assets/banner-dark.png">
  <img alt="DeltaDot" src="https://raw.githubusercontent.com/utdevnp/DeltaDot/main/assets/banner-light.png" width="100%">
</picture>

# DeltaDot

> A desktop workspace for tracking releases across Git repositories, pull requests, and Kubernetes deployments.

DeltaDot scans Git repositories in a workspace, compares branches, collects pull requests, and helps you see how Git changes line up with deployed Kubernetes images. It also includes Jira-linked AI reviews, deployment mapping, in-app notifications, and a local infrastructure simulator.

[Open the User Guide](USER_GUIDE.md) for setup steps and feature workflows.

## The story

**More than 20 repositories. Multiple services. Release plans that had to stay in sync.**

As a tech lead on a microservices project, I managed release plans and reviewed critical pull requests across more than 20 repositories. Every release meant tracking what had merged, what was still waiting, and which changes needed to reach UAT or production. With work spread across so many repositories, it was easy to lose track of a change. Developers faced the same uncertainty about which pull requests had merged and which were still pending.

Then came deployment checks. After sorting through the Git changes, I still had to deploy services to Kubernetes and compare the running images with the latest Git tags. Doing that service by service was tedious, exhausting, and easy to get wrong.

I built DeltaDot to bring repository and pull request status together with release tracking and Kubernetes views. Now I can see more of the release picture in one place, check what has merged, and compare deployed images with Git tags. It makes release work easier to manage and helps reduce the chance of missed changes or version drift.

## Features

- **Workspace-wide Git monitoring** — Find repositories under a workspace folder, sync them together, and compare configured base and release branches.
- **Clone repositories** — Clone another repository directly into the active workspace.
- **Commit and tag comparisons** — Review commits ahead of or behind a branch, inspect commit details, and compare deployed image tags with Git tags.
- **Pull request tracking** — Fetch and filter pull requests from GitHub, GitLab, and Bitbucket. Review changed files, comments, approvals, and PR details.
- **Start a pull request** — Open the Git provider's comparison page for the configured base and release branches from the Dashboard.
- **AI-assisted PR reviews** — Review a PR with its diff and optional Jira issue context. Use OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, or Ollama, then edit the result or submit it as a PR comment.
- **Jira links** — Detect Jira issue keys in branch names and PR details, then open linked issue information during a review.
- **Deployment Mapping** — Connect Git repositories to Kubernetes deployments, group services into domains, compare deployed images with Git tags, and generate mapping reports.
- **Kubernetes tools** — Browse contexts, namespaces, workloads, and other resources; inspect deployment details and pod logs; watch for updates; compare deployments across contexts; and request supported workload actions.
- **Infrastructure Simulator** — Draw a service and network flow, configure policies and token scopes, simulate requests, inspect traces, and compare saved profiles. Simulations run locally and do not operate live infrastructure.
- **Dashboard and notifications** — Review recent repository and Kubernetes activity, pull request status, health summaries, and in-app operation results.
- **Multiple workspaces and branch pairs** — Keep workspace settings separate and cycle through saved branch comparisons.
- **Local persistence and themes** — Save workspace data locally and choose dark, light, or system appearance.

## Tech stack

- **Desktop:** Electron
- **UI:** React 19, TypeScript, Vite 8
- **Storage:** SQLite through Node.js `node:sqlite`
- **Kubernetes:** `@kubernetes/client-node`
- **Infrastructure canvas:** React Flow (`@xyflow/react`)
- **Styling:** CSS variables, Tailwind CSS 4, and daisyUI 5

## Prerequisites

- macOS to run the packaged application.
- Node.js, npm, and Git to run or build DeltaDot from source.
- A GitHub, GitLab, or Bitbucket token for pull request features.
- Optional: Jira credentials for issue details, an AI provider for AI reviews, and a working Kubernetes context for Kubernetes and Mapping features.

## Get started from source

```sh
npm install
npm run dev
```

On first launch, choose a workspace folder that contains your Git repositories. Set its base and release branches in **Settings → Workspace**, then use `Shift+S` to sync all repositories. Add provider credentials under **Settings → Git Provider** to load pull requests.

Build and run the production app locally:

```sh
npm run build
npm run start
```

Create a universal macOS package (`.dmg` and `.zip`):

```sh
npm run package
```

The package is written to `release/`. See [macOS packaging](#macos-packaging) for signing and permission notes.

## Data and connections

DeltaDot stores workspace settings, configuration, caches, mappings, simulator profiles, and notification history in a local SQLite database at `~/.deltadot/deltadot.sqlite`. The app attempts to create the data directory with restricted permissions and set the database file to mode `0600` where supported. The database is not encrypted by DeltaDot.

Git comparisons run against local repositories. Pull request data comes from the Git provider you configure. AI review sends the PR diff and any linked Jira context to the selected AI provider; use Ollama if you want to configure a local model endpoint. Kubernetes features use contexts from your kubeconfig. DeltaDot's Infrastructure Simulator evaluates the model you build locally and does not send requests to modeled services.

## macOS packaging

The packaged app is currently unsigned by an Apple Developer ID and is not notarized. macOS may require you to right-click the app, choose **Open**, and confirm the first launch.

DeltaDot ad-hoc signs the finished app bundle. To use a stable local signing identity so macOS can remember file-access permissions, create the certificate once and rebuild with it:

```sh
bash build/create-signing-cert.sh
DELTADOT_SIGNING_IDENTITY="DeltaDot Signing" npm run package
```

macOS may ask for access when your workspace is in Documents, Desktop, Downloads, or on a network or removable volume. You can grant Full Disk Access in **System Settings → Privacy & Security**, or move the workspace to a location such as `~/workspace`. A stable signing identity lets macOS remember access grants per protected location.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `j` / `k` or `↑` / `↓` | Move through the current list |
| `Enter` | Open the selected item; in the PR list, start its AI review |
| `s` | Sync the selected repository |
| `Shift+S` | Sync all repositories |
| `p` / `P` | Open pull requests for the selected repository / all repositories |
| `⌘N` / `Ctrl+N` | Clone a repository into the active workspace |
| `K` | Open Kubernetes from the repository view |
| `x` | Cycle saved branch comparisons in repository views |
| `w` / `W` | Switch workspace / open the workspace picker (`w` watches the current Kubernetes tab) |
| `e` | Open settings |
| `/` / `:` | Search / open command mode |
| `f` | Cycle pull request filters |
| `o` | Open the selected PR, commit, or Git comparison in a browser |
| `Escape` / `b` | Go back or close the current tab |
| `q` | Quit DeltaDot |

Shortcuts depend on the active view. Open **Settings → Shortcuts** for the in-app summary.

## Development

```sh
npm run build   # Build renderer and Electron process
npm test        # Build Electron code and run the Node test files
```

## Project structure

```text
DeltaDot/
├── electron/       # Main process, IPC handlers, and preload bridge
├── core/           # Git, provider, Jira, Kubernetes, storage, and simulator logic
├── src/            # React application and views
├── scripts/        # Build helpers and Node tests
├── build/          # App icon, signing helpers, and entitlements
├── README.md
└── USER_GUIDE.md
```

## License

MIT
