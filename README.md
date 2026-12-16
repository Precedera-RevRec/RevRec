# Precedera RevRec

An open-source Windows desktop app that reviews a customer contract under ASC 606 and drafts a revenue recognition checklist as an Excel workbook. You supply the AI model access: sign in with your ChatGPT plan, or use your own API key for OpenAI, Anthropic, Google Gemini, xAI or any OpenAI-compatible endpoint.

RevRec produces a first draft for an accountant to review. Every workbook lists its assumptions and open items, and each conclusion is paired with a verbatim quote from the contract.

Licensed under Apache-2.0. See `LICENSE` and `NOTICE`.

## What it does

1. **Intake.** PDF and Word (.docx) files, extracted on your device. PDFs need a text layer; scanned documents are not supported.
2. **Extract facts**, then an optional **guidance lookup** in the Precedera Technical Library.
3. **Analyze and conclude**: scope, promises, performance obligations, over-time criteria, pattern and period, transaction price and allocation. Each conclusion carries a status (supported, conditional or unresolved), with assumptions and open items listed.
4. **Review** by a second model call, after which each finding is checked against the documents and the supported ones are applied.
5. **Verify quotes** word for word against the documents.
6. **Render** the workbook in code: six checklist tabs plus Source Quotes, and Technical References when the library was used.

The app includes a finished sample review of a fictional contract that opens without a key or sign-in.

## Where your data goes

- Contract text goes only to the model provider you choose.
- The Precedera Technical Library is optional and a paid service. When you connect it, Precedera receives search queries, which may include details from your contract.
- API keys and sign-in tokens are kept in an encrypted store on your device.
- The app has no self-update and no telemetry.

## Build from source

Requires Node.js 22.12 or later.

```
npm ci
npm run check
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the app with hot reload |
| `npm run check` | Type-checks and lints, including the layer-boundary rules |
| `npm run build` | Builds main, preload and renderer into `out/` |
| `npm run dist:dir` | Unpacked Windows build in `dist/win-unpacked/` |

## Layout

| Folder | Layer |
| --- | --- |
| `ui/` | React renderer. Reaches the host only through `ui/api.ts` |
| `engine/` | Workflows, prompts, pipeline runner, validation, text extraction, quote checks, workbook rendering. No Electron or Node-only APIs |
| `providers/` | OpenAI (API key), ChatGPT plan, Anthropic, Gemini, OpenAI-compatible |
| `knowledge/` | Precedera Technical Library client and response parsing |
| `auth/`, `history/`, `ipc/` | Electron host: sign-ins, encrypted credential store, settings, run records, IPC, window |

The review prompts are in `engine/workflows/contract-review/prompt-text.ts`.

## Reporting a problem

Open an issue at https://github.com/Precedera-RevRec/RevRec/issues.
