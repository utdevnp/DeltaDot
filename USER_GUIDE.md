# DeltaDot User Guide

DeltaDot helps you follow a release across Git repositories, pull requests, and Kubernetes deployments. This guide explains the main features and how to use them.

## What you can do

- Scan and sync repositories in one or more workspaces.
- Clone a remote repository into the active workspace.
- Compare base and release branches, inspect commits, and see tag differences.
- Fetch pull requests from GitHub, GitLab, or Bitbucket and review their details.
- Run AI-assisted PR reviews with optional Jira context.
- Map repositories to Kubernetes deployments and check deployed image tags against Git tags.
- Browse Kubernetes resources, inspect workloads and logs, compare contexts, and run supported actions.
- Model a service flow and test network, routing, and access policies in the local Infrastructure Simulator.
- Review in-app notifications for syncs, PR refreshes, Kubernetes actions, and mapping results.

## First launch

### 1. Set up a workspace

Open **Settings → Workspace** and choose a folder that contains your local Git repositories. Set the **Base branch** and **Release branch** used for comparisons. If you work with several workspaces, add each one separately; their settings and saved data remain associated with that workspace.

DeltaDot scans the workspace and displays the repositories it finds. Use `s` to sync the selected repository or `Shift+S` to sync all repositories. The configured sync interval controls background refreshes.

To add another repository, use `⌘N` on macOS or `Ctrl+N` on Windows/Linux and enter its Git URL. DeltaDot clones it into the active workspace and syncs it.

### 2. Connect Git provider features

Open **Settings → Git Provider**, choose GitHub, GitLab, or Bitbucket, and add an API token with access to the repositories and pull requests you want to view. Use `p` to fetch PRs for the selected repository or `P` to fetch PRs across the workspace.

### 3. Add optional Jira and AI settings

In **Settings → Task / Jira**, enter your Jira URL and credentials if you want issue details in reviews. DeltaDot can find issue keys in PR titles, descriptions, or source branches.

In **Settings → AI Review**, select an AI provider and configure its key, endpoint, and model as needed. Ollama can be configured for a local model endpoint. A review sends the PR diff and available Jira context to the selected provider.

### 4. Connect Kubernetes when needed

DeltaDot reads contexts from the kubeconfig available to the app. Open **Kubernetes** and enable the contexts you want to use. Kubernetes and Deployment Mapping data is read from the selected cluster contexts; make sure the active context is the one you intend to inspect before taking an action.

## Main views

### Dashboard

The Dashboard summarizes repository activity, pull request updates, Kubernetes health, recent cluster activity, and Jira links found in PRs. Use the cards to open the related repository, PR, or Kubernetes view.

### Repositories and commits

The Repositories view shows sync and branch comparison status for each local repository. Select a repository to see commits in the configured branch comparison. Open a commit to inspect its details, or press `o` to open the comparison or commit in your Git provider when a remote URL is available.

If you have saved more than one branch pair, press `x` in repository views to cycle between them. Change branch pairs and sync intervals in workspace settings.

### Pull requests

Open the PR view for one repository with `p`, or for all repositories with `P`. Use `f` to cycle through open, closed, and all PRs. Select a PR to see its description, files, commits, comments, and review information. Use `o` to open it in the browser.

The Dashboard's **Create pull request** action opens the Git provider comparison page for the configured base and release branches so you can review and create the PR there.

DeltaDot can post PR comments and approvals through the configured Git provider. These actions write to the remote pull request.

### AI review

Select a PR and press `Enter` to open its AI review. The review flow gathers PR details and, when configured and available, the linked Jira issue before requesting a review from your selected AI provider. Review text streams into the app; you can inspect the run log, edit the result, and submit it as a PR comment.

AI review is optional. Review content is sent to the provider configured in **Settings → AI Review**. Use a local Ollama endpoint if you do not want to send review content to a hosted AI provider.

### Deployment Mapping

Deployment Mapping connects local Git repositories to deployments in Kubernetes. A mapping tab can use a Kubernetes context and an optional **Last release context**. You can:

1. Open **Mapping** and choose or create a mapping tab.
2. Choose the current Kubernetes context and, if useful, a different last-release context.
3. Edit mappings to associate each deployment with its Git repository. Add domains to group related services.
4. Refresh the mapping to compare the deployed image tag with the repository's Git tags and branch history.
5. Review statuses such as **Synced**, **Changed**, **Not synced**, **Unmapped**, or **Check failed**. Open a comparison to inspect the Git changes behind a difference.
6. Generate a mapping report to capture the current release picture.

Mapping checks compare existing Git and Kubernetes state; they do not build images or deploy a release.

### Kubernetes

The Kubernetes view uses contexts from your kubeconfig. Each context has its own tab, namespace, refresh or watch state, and resource selection. Available resource types include deployments, pods, ConfigMaps, Secrets, services, StatefulSets, DaemonSets, Ingresses, Jobs, CronJobs, and nodes.

Select a deployment to inspect its image, containers, environment, resources, probes, and related pods. For pods, open container logs and optionally stream new lines. Context comparison tabs let you compare deployments across environments.

DeltaDot can request supported Kubernetes actions, including restarting deployments and deleting selected resources. Check the active context and namespace before acting. Resource deletion is permanent. Bulk actions are disabled for production contexts.

### Infrastructure Simulator

The Infrastructure Simulator lets you build a local model of a request path with clients, networks, NAT, firewalls, gateways, middleware, API services, databases, and external dependencies. Connect the nodes, set their policies, then create a request scenario with a method, path, source, headers, parameters, payload, and optional token profile.

Run the scenario to see where the request is allowed or blocked and inspect the trace for each node. You can save profiles, scenarios, scope maps, and token profiles; compare a release profile with a baseline; and review past simulation runs.

The simulator evaluates the model in DeltaDot. It does not create network routes, call external services, execute application code, connect to databases, or change live infrastructure.

### Notifications

Use the bell in the top bar to see recent in-app notifications, mark them read, or open the full notification history. Notifications can report repository sync results, pull request refresh errors, Kubernetes action results, and Mapping reports or detected changes. Choose which categories to store in **Settings → Notifications**; Kubernetes notifications can be limited to selected contexts.

## Settings

- **Workspace:** repository folder, branch comparisons, and sync interval.
- **Git Provider:** Git host and API token.
- **Task / Jira:** Jira connection details for issue context.
- **AI Review:** provider, API key, endpoint, model, and prompt.
- **Appearance:** global dark, light, or system theme.
- **Notifications:** in-app categories and Kubernetes context filters.
- **Shortcuts:** keyboard reference.
- **Advanced:** additional workspace and application options.

## Keyboard reference

| Shortcut | Use |
|---|---|
| `j` / `k` or `↑` / `↓` | Move through a list |
| `Enter` | Open a selected repository, commit, workload, or PR review depending on the view |
| `s` / `Shift+S` | Sync one repository / sync all repositories |
| `p` / `P` | Pull requests for one repository / all repositories |
| `⌘N` / `Ctrl+N` | Clone a repository into the active workspace |
| `K` | Open Kubernetes from the repository view |
| `x` | Cycle saved branch pairs in repository views |
| `w` / `W` | Cycle workspaces / open the workspace picker; in Kubernetes, `w` toggles watch |
| `e` | Open settings |
| `/` / `:` | Search / command mode |
| `f` | Change the pull request state filter |
| `o` | Open a PR, commit, or Git comparison in a browser |
| `Escape` / `b` | Go back or close a Kubernetes tab |
| `q` | Quit DeltaDot |

Shortcuts can depend on the active view. The **Settings → Shortcuts** screen shows the current in-app list.

## Local data and external services

DeltaDot stores settings, workspace data, repository and PR caches, mappings, simulator profiles, and notification history in `~/.deltadot/deltadot.sqlite`. Older DeltaDot JSON settings and cache files are migrated into the database. The app attempts to restrict database file permissions where the operating system supports it. The database is not encrypted by DeltaDot.

Git comparisons use your local repositories. PRs and comments use your configured Git provider. AI reviews send the PR diff and available Jira details to your selected AI provider. Kubernetes views and actions use your kubeconfig and access the selected cluster. The Infrastructure Simulator is local and does not contact modeled infrastructure.

## macOS permissions

macOS may ask DeltaDot to access a workspace inside Documents, Desktop, Downloads, or a network or removable volume. Grant access in the macOS prompt or add DeltaDot under **System Settings → Privacy & Security → Full Disk Access**. Moving a workspace to a less restricted location, such as `~/workspace`, can avoid repeated prompts.

## Build from source

```sh
npm install
npm run dev
```

For a production build and local run:

```sh
npm run build
npm run start
```

For a universal macOS `.dmg` and `.zip` package:

```sh
npm run package
```

The app is not notarized. For a stable signing identity on the build Mac, run `bash build/create-signing-cert.sh` once, then package with `DELTADOT_SIGNING_IDENTITY="DeltaDot Signing" npm run package`.
