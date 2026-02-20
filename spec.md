# logslim — Extract signal from LLM session transcripts

## What it does
Reads JSONL session transcript files (OpenClaw/Claude Code format) and extracts only the high-signal content: decisions made, errors encountered, files changed, commands run, and key outcomes. Strips tool call noise, repeated context, and verbose tool outputs.

## Why WE need it
- **82MB** of session files in `~/.openclaw/agents/main/sessions/` (1531 files)
- Our `knowledge-extractor` cron reads full transcripts to find learnings — wasteful
- When debugging "what happened in that session?", we read megabytes of JSONL noise
- Trimmed transcripts = faster knowledge extraction + less token burn + easier review

## How WE will use it
1. **knowledge-extractor cron** — pipe sessions through logslim before LLM analysis (save 60-80% tokens)
2. **Manual debugging** — `logslim ~/.openclaw/agents/main/sessions/<id>.jsonl` to quickly see what happened
3. **sessions-cleanup** — archive slimmed versions, delete originals older than N days

## CLI interface
```
logslim <file.jsonl> [options]

Options:
  --format <text|json|md>   Output format (default: md)
  --include <types>         Comma-separated: decisions,errors,files,commands,summary (default: all)
  --max-content <chars>     Max chars per message content (default: 500, 0=unlimited)
  --no-tools                Strip tool calls/results entirely
  --stats                   Show session stats (messages, tokens, duration)
  --stdin                   Read from stdin
```

## Output (markdown format)
```markdown
# Session: <id>
**Started:** 2026-02-20 10:00 | **Duration:** 12m | **Messages:** 24 | **Model:** claude-sonnet-4-5

## Decisions
- Chose to skip ctxpack (name taken, OpenClaw handles natively)
- Moved to logslim as next tool in pipeline

## Errors
- (none)

## Files Changed
- projects/clawd-income/STATE.md (edited)

## Commands Run
- npm search ctxpack
- du -sh ~/.openclaw/agents/main/sessions/

## Key Exchanges
> **user:** What's the next tool?
> **assistant:** logslim — session transcripts are 82MB...
```

## Expected savings
- knowledge-extractor: ~70% token reduction (skip tool noise, trim content)
- Manual review: minutes → seconds for "what happened in session X?"
- Disk: archived slim versions are 5-10x smaller

## Technical notes
- Input: JSONL with `type: message|session|model_change|custom` records
- Messages have `message.role: user|assistant|toolResult`
- Tool results are the biggest noise source (full file contents, command outputs)
- Pure Node.js, zero dependencies (read JSONL, filter, format)
