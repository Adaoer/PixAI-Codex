# PixAI Codex Bridge

PixAI now starts a local Codex bridge together with the desktop app. It keeps the original UI, IPC API, database, and image generation flow intact, while giving Codex a direct local control surface for text-to-image, image-to-image, re-editing, prompt help, and gallery management.

The bridge listens on:

```text
http://127.0.0.1:43117
```

Set `PIXAI_CODEX_PORT` before starting PixAI to change the port. Set `PIXAI_CODEX_BRIDGE=0` to disable the bridge.

## Command Line

Start PixAI first, then call:

```powershell
pnpm codex -- health
pnpm codex -- generate --prompt "a glass greenhouse at sunrise" --ratio 1:1 --n 1
pnpm codex -- history --limit 5
pnpm codex -- reedit --id <historyId> --prompt "make it dusk, warmer light"
pnpm codex -- favorite --id <historyId> --favorite true
pnpm codex -- delete --id <historyId>
pnpm codex -- export --ids <id1>,<id2> --directory C:\Temp\PixAI
```

For complex requests, pass JSON:

```powershell
pnpm codex -- generate --json '{"prompt":"a clean product photo of a matte black camera","ratio":"3:2","quality":"high","referenceImagePaths":["C:\\Temp\\reference.png"]}'
```

## HTTP API

All responses are JSON except `GET /images/:id/file`, which returns the image bytes.

### Generate

```http
POST /generate
Content-Type: application/json

{
  "prompt": "a glass greenhouse at sunrise",
  "ratio": "1:1",
  "size": "1024x1024",
  "quality": "high",
  "n": 1,
  "referenceImagePaths": ["C:\\Temp\\reference.png"]
}
```

If `referenceImagePaths`, `referenceHistoryIds`, or `referenceImageIds` are supplied, PixAI uses its existing image edit flow. Generated images are saved to the normal PixAI history and local image folder.

Useful fields:

```text
conversationId, title, prompt, model, ratio, size, quality, n,
outputFormat, outputCompression, background, moderation, stream,
partialImages, inputFidelity, maxRetries, generationTimeoutSeconds,
referenceImageIds, referenceHistoryIds, referenceImagePaths,
useConversationReferences, clearReferences
```

`clearReferences` defaults to `false`. Set it to `true` only when the external request should clear the current PixAI conversation reference strip before importing or selecting new references.

`useConversationReferences` defaults to `false`. Set it to `true` to generate from the active conversation's current reference images when no explicit references are passed.

### Re-Edit Existing Image

```http
POST /images/:id/reedit
Content-Type: application/json

{
  "prompt": "same composition, rainy night, neon reflections"
}
```

The source image is copied into PixAI's reference image folder and then sent through the existing image-to-image path.

### Gallery

```http
GET /history?query=greenhouse&sort=newest&favoritesOnly=false&status=succeeded&limit=20
GET /images/:id
GET /images/:id/file
PATCH /images/:id/favorite
DELETE /images/:id
POST /images/export
```

Favorite body:

```json
{ "favorite": true }
```

Export body:

```json
{ "ids": ["history-id-1", "history-id-2"], "directory": "C:\\Temp\\PixAI" }
```

### Settings And Prompts

```http
GET /settings
PATCH /settings
POST /prompt/inspire
POST /prompt/enrich
```

Settings body:

```json
{
  "baseURL": "https://api.openai.com",
  "apiKey": "sk-...",
  "defaultModel": "gpt-image-2",
  "promptModel": "gpt-5.4-mini"
}
```

Prompt enrich body:

```json
{ "prompt": "a quiet courtyard", "hasReferenceImages": false }
```

## UI Sync

When Codex uses the bridge, PixAI sends a local change event to the renderer. The UI reloads conversations, history, settings, and runs from the same database, so externally generated or edited images appear in the original workspace and gallery without changing the original app workflow.

## Local Safety

The bridge binds only to `127.0.0.1`. Browser CORS is limited to local origins. It is intended for local Codex automation on the same machine, not for remote network access.
