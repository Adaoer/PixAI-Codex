import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { basename, extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow } from 'electron'
import {
  DEFAULT_IMAGE_GENERATION_TIMEOUT_SECONDS,
  DEFAULT_IMAGE_MAX_RETRIES,
  DEFAULT_IMAGE_OUTPUT_FORMAT,
  DEFAULT_MODEL,
  getDefaultImageSize
} from '@shared/image-options'
import { appVersion } from '@shared/app-version'
import type {
  CodexBridgeChangeEvent,
  CodexGenerateImageInput,
  CodexReeditImageInput,
  Conversation,
  ConversationCreateInput,
  GenerateImageInput,
  HistoryListOptions,
  ImageBackground,
  ImageInputFidelity,
  ImageModeration,
  ImageOutputFormat,
  ImageQuality,
  ImageRatio,
  ImageStatus,
  ProviderSettingsUpdate,
  ReferenceImage
} from '@shared/types'
import { copySelectedHistoryImages } from './batch-download'
import type { AppDatabase } from './database'
import type { ImageService } from './image-service'
import type { PromptService } from './prompt-service'
import type { SettingsStore } from './settings'

type CodexBridgeDependencies = {
  database: AppDatabase
  settings: SettingsStore
  imageService: ImageService
  promptService: PromptService
}

type BridgeResponse = {
  status?: number
  body?: unknown
  headers?: Record<string, string>
  rawBody?: Buffer | string
}

type RouteContext = {
  method: string
  url: URL
  request: IncomingMessage
  body: unknown
}

type JsonRecord = Record<string, unknown>

type ImportedReference = ReferenceImage & {
  sourcePath: string
  sourceHistoryId?: string
}

export const CODEX_BRIDGE_PORT = 43117
const CODEX_BRIDGE_HOST = '127.0.0.1'
const MAX_REQUEST_BYTES = 2 * 1024 * 1024
const DEFAULT_ALLOWED_ORIGINS = new Set(['null', `http://${CODEX_BRIDGE_HOST}:${CODEX_BRIDGE_PORT}`])
const VALID_RATIOS: ImageRatio[] = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9', '9:21']
const VALID_QUALITIES: ImageQuality[] = ['auto', 'low', 'medium', 'high']
const VALID_OUTPUT_FORMATS: ImageOutputFormat[] = ['png', 'jpeg', 'webp']
const VALID_BACKGROUNDS: ImageBackground[] = ['auto', 'opaque']
const VALID_MODERATIONS: ImageModeration[] = ['auto', 'low']
const VALID_INPUT_FIDELITIES: ImageInputFidelity[] = ['low', 'high']
const VALID_HISTORY_SORTS: Array<NonNullable<HistoryListOptions['sort']>> = ['newest', 'oldest']

export class CodexBridgeServer {
  private server: Server | null = null
  private port = Number(process.env.PIXAI_CODEX_PORT || CODEX_BRIDGE_PORT)

  constructor(private readonly deps: CodexBridgeDependencies) {}

  start(): void {
    if (process.env.PIXAI_CODEX_BRIDGE === '0' || this.server) {
      return
    }

    this.server = createServer((request, response) => {
      void this.handle(request, response)
    })

    this.server.on('error', (error) => {
      console.error('[PixAI Codex] Bridge failed to start:', error)
    })

    this.server.listen(this.port, CODEX_BRIDGE_HOST, () => {
      const address = this.server?.address()
      const actualPort = typeof address === 'object' && address ? address.port : this.port
      this.port = actualPort
      console.log(`[PixAI Codex] Bridge listening on http://${CODEX_BRIDGE_HOST}:${actualPort}`)
    })
  }

  close(): void {
    this.server?.close()
    this.server = null
  }

  notify(type: CodexBridgeChangeEvent['type'], event: Omit<CodexBridgeChangeEvent, 'type' | 'createdAt'> = {}): void {
    const change: CodexBridgeChangeEvent = {
      ...event,
      type,
      createdAt: new Date().toISOString()
    }
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send('codex:changed', change)
    }
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      this.setCorsHeaders(request, response)
      if (request.method === 'OPTIONS') {
        response.writeHead(204)
        response.end()
        return
      }

      const host = request.headers.host || `${CODEX_BRIDGE_HOST}:${this.port}`
      const url = new URL(request.url || '/', `http://${host}`)
      const method = request.method || 'GET'
      const body = await readJsonBody(request)
      const result = await this.route({ method, url, request, body })
      writeResponse(response, result)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      writeResponse(response, {
        status,
        body: {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      })
    }
  }

  private async route(context: RouteContext): Promise<BridgeResponse> {
    const path = trimTrailingSlash(context.url.pathname)
    if (context.method === 'GET' && path === '/health') return this.health()
    if (context.method === 'GET' && path === '/settings') return { body: this.deps.settings.getPublicSettings() }
    if (context.method === 'PATCH' && path === '/settings') return this.updateSettings(context.body)
    if (context.method === 'GET' && path === '/conversations') return { body: this.deps.database.listConversations() }
    if (context.method === 'POST' && path === '/conversations') return this.createConversation(context.body)
    if (context.method === 'GET' && path === '/history') return this.listHistory(context.url)
    if (context.method === 'POST' && path === '/generate') return this.generate(context.body)
    if (context.method === 'POST' && path.startsWith('/images/') && path.endsWith('/reedit')) {
      return this.reedit(extractPathId(path, '/images/', '/reedit'), context.body)
    }
    if (context.method === 'GET' && path.startsWith('/images/') && path.endsWith('/file')) {
      return this.imageFile(extractPathId(path, '/images/', '/file'))
    }
    if (context.method === 'GET' && path.startsWith('/images/')) return this.getHistory(extractPathId(path, '/images/', ''))
    if (context.method === 'DELETE' && path.startsWith('/images/')) return this.deleteHistory(extractPathId(path, '/images/', ''))
    if (context.method === 'PATCH' && path.startsWith('/images/') && path.endsWith('/favorite')) {
      return this.favoriteHistory(extractPathId(path, '/images/', '/favorite'), context.body)
    }
    if (context.method === 'POST' && path === '/images/export') return this.exportImages(context.body)
    if (context.method === 'POST' && path === '/prompt/inspire') return this.inspirePrompt(context.body)
    if (context.method === 'POST' && path === '/prompt/enrich') return this.enrichPrompt(context.body)

    throw new HttpError(404, `Unknown Codex bridge route: ${context.method} ${path}`)
  }

  private health(): BridgeResponse {
    return {
      body: {
        ok: true,
        app: 'PixAI',
        version: appVersion,
        bridge: 'codex',
        host: CODEX_BRIDGE_HOST,
        port: this.port,
        endpoints: [
          'GET /health',
          'GET /settings',
          'PATCH /settings',
          'GET /conversations',
          'POST /conversations',
          'GET /history',
          'GET /images/:id',
          'GET /images/:id/file',
          'DELETE /images/:id',
          'PATCH /images/:id/favorite',
          'POST /images/:id/reedit',
          'POST /images/export',
          'POST /generate',
          'POST /prompt/inspire',
          'POST /prompt/enrich'
        ]
      }
    }
  }

  private updateSettings(body: unknown): BridgeResponse {
    const input = asRecord(body)
    const update: ProviderSettingsUpdate = {}
    if ('baseURL' in input) update.baseURL = readOptionalString(input.baseURL, 'baseURL')
    if ('apiKey' in input) update.apiKey = input.apiKey === null ? null : readOptionalString(input.apiKey, 'apiKey')
    if ('defaultModel' in input) update.defaultModel = readOptionalString(input.defaultModel, 'defaultModel')
    if ('promptModel' in input) update.promptModel = readOptionalString(input.promptModel, 'promptModel')
    const settings = this.deps.settings.update(update)
    this.notify('settings')
    return { body: settings }
  }

  private createConversation(body: unknown): BridgeResponse {
    const input = asRecord(body, true)
    const createInput: ConversationCreateInput = {}
    const ratio = readEnum(input.ratio, VALID_RATIOS, 'ratio', true)
    if (ratio) createInput.ratio = ratio
    if ('size' in input) createInput.size = readOptionalString(input.size, 'size')
    const quality = readEnum(input.quality, VALID_QUALITIES, 'quality', true)
    if (quality) createInput.quality = quality
    if ('n' in input) createInput.n = readInteger(input.n, 'n', 1, 10)
    if ('model' in input) createInput.model = readOptionalString(input.model, 'model')
    const outputFormat = readEnum(input.outputFormat, VALID_OUTPUT_FORMATS, 'outputFormat', true)
    if (outputFormat) createInput.outputFormat = outputFormat
    if ('outputCompression' in input) createInput.outputCompression = readNullableInteger(input.outputCompression, 'outputCompression', 0, 100)
    const background = readEnum(input.background, VALID_BACKGROUNDS, 'background', true)
    if (background) createInput.background = background
    const moderation = readEnum(input.moderation, VALID_MODERATIONS, 'moderation', true)
    if (moderation) createInput.moderation = moderation
    if ('stream' in input) createInput.stream = readBoolean(input.stream, 'stream')
    if ('partialImages' in input) createInput.partialImages = readNullableInteger(input.partialImages, 'partialImages', 0, 3)
    const inputFidelity = readEnum(input.inputFidelity, VALID_INPUT_FIDELITIES, 'inputFidelity', true)
    if (inputFidelity) createInput.inputFidelity = inputFidelity
    if ('maxRetries' in input) createInput.maxRetries = readInteger(input.maxRetries, 'maxRetries', 0, 10)
    if ('generationTimeoutSeconds' in input) {
      createInput.generationTimeoutSeconds = readInteger(input.generationTimeoutSeconds, 'generationTimeoutSeconds', 1, 24 * 60 * 60)
    }
    if ('autoSaveHistory' in input) createInput.autoSaveHistory = readBoolean(input.autoSaveHistory, 'autoSaveHistory')
    if ('keepFailureDetails' in input) createInput.keepFailureDetails = readBoolean(input.keepFailureDetails, 'keepFailureDetails')

    const conversation = this.deps.database.createConversation(createInput)
    const title = readOptionalString(input.title, 'title')?.trim()
    const next = title ? this.deps.database.updateConversation(conversation.id, { title }) : conversation
    this.notify('conversation', { conversationId: next.id })
    return { status: 201, body: next }
  }

  private listHistory(url: URL): BridgeResponse {
    const status = url.searchParams.get('status')
    const options: HistoryListOptions = {
      query: url.searchParams.get('query') || undefined,
      sort: readEnum(url.searchParams.get('sort') || undefined, VALID_HISTORY_SORTS, 'sort', true) || undefined,
      favoritesOnly: parseOptionalBooleanQuery(url.searchParams.get('favoritesOnly')) ?? undefined
    }
    const limit = parseOptionalIntegerQuery(url.searchParams.get('limit'), 'limit', 1, 500)
    const offset = parseOptionalIntegerQuery(url.searchParams.get('offset'), 'offset', 0, Number.MAX_SAFE_INTEGER) || 0
    const statusFilter = readEnum(status || undefined, ['succeeded', 'failed'] as ImageStatus[], 'status', true)
    const allItems = this.deps.database.listHistory(options)
    const filtered = statusFilter ? allItems.filter((item) => item.status === statusFilter) : allItems
    const items = filtered.slice(offset, limit ? offset + limit : undefined).map((item) => enrichHistoryItem(item, this.port))
    return {
      body: {
        total: filtered.length,
        offset,
        limit: limit || null,
        items
      }
    }
  }

  private async generate(body: unknown): Promise<BridgeResponse> {
    const input = readCodexGenerateInput(body)
    const prepared = this.prepareGeneration(input)
    const result = await this.deps.imageService.generate(prepared.generateInput)
    const items = result.items.map((item) => enrichHistoryItem(item, this.port))
    this.notify('generation', {
      conversationId: prepared.conversation.id,
      runId: result.run.id,
      historyIds: result.items.map((item) => item.id),
      referenceImageIds: prepared.references.map((reference) => reference.id)
    })
    return {
      status: result.errorMessage ? 202 : 201,
      body: {
        ...result,
        items,
        run: {
          ...result.run,
          items
        },
        conversation: this.deps.database.getConversation(prepared.conversation.id),
        references: prepared.references,
        importedReferences: prepared.importedReferences
      }
    }
  }

  private async reedit(historyId: string, body: unknown): Promise<BridgeResponse> {
    const source = this.requireHistory(historyId)
    if (source.status !== 'succeeded' || !source.filePath) {
      throw new HttpError(400, 'Only succeeded images with a local file can be edited.')
    }

    const input = readCodexReeditInput(body)
    const prepared = this.prepareGeneration({
      ...input,
      prompt: input.prompt?.trim() || source.prompt,
      conversationId: input.conversationId ?? source.conversationId ?? undefined,
      referenceHistoryIds: [source.id],
      clearReferences: input.clearReferences ?? true,
      ratio: input.ratio ?? source.ratio,
      size: input.size ?? source.size ?? undefined,
      quality: input.quality ?? source.quality,
      model: input.model ?? source.model
    })
    const result = await this.deps.imageService.generate(prepared.generateInput)
    const items = result.items.map((item) => enrichHistoryItem(item, this.port))
    this.notify('generation', {
      conversationId: prepared.conversation.id,
      runId: result.run.id,
      historyIds: result.items.map((item) => item.id),
      referenceImageIds: prepared.references.map((reference) => reference.id)
    })
    return {
      status: result.errorMessage ? 202 : 201,
      body: {
        source: enrichHistoryItem(source, this.port),
        ...result,
        items,
        run: {
          ...result.run,
          items
        },
        conversation: this.deps.database.getConversation(prepared.conversation.id),
        references: prepared.references,
        importedReferences: prepared.importedReferences
      }
    }
  }

  private getHistory(id: string): BridgeResponse {
    return { body: enrichHistoryItem(this.requireHistory(id), this.port) }
  }

  private deleteHistory(id: string): BridgeResponse {
    const item = this.requireHistory(id)
    this.deps.database.deleteHistory(id)
    this.notify('history', { conversationId: item.conversationId || undefined, historyIds: [id] })
    return { body: { ok: true, deletedId: id } }
  }

  private favoriteHistory(id: string, body: unknown): BridgeResponse {
    const input = asRecord(body)
    const item = this.deps.database.setFavorite(id, readBoolean(input.favorite, 'favorite'))
    this.notify('history', { conversationId: item.conversationId || undefined, historyIds: [id] })
    return { body: enrichHistoryItem(item, this.port) }
  }

  private exportImages(body: unknown): BridgeResponse {
    const input = asRecord(body)
    const ids = readStringArray(input.ids, 'ids')
    const directory = readRequiredString(input.directory, 'directory')
    mkdirSync(directory, { recursive: true })
    const result = copySelectedHistoryImages({
      ids,
      directory,
      getHistory: (id) => this.deps.database.getHistory(id)
    })
    return { body: result }
  }

  private imageFile(id: string): BridgeResponse {
    const item = this.requireHistory(id)
    if (item.status !== 'succeeded' || !item.filePath || !existsSync(item.filePath)) {
      throw new HttpError(404, 'Image file not found.')
    }
    return {
      rawBody: readFileSync(item.filePath),
      headers: {
        'Content-Type': mimeTypeFromPath(item.filePath),
        'Content-Disposition': `inline; filename="${basename(item.filePath).replace(/"/g, '')}"`
      }
    }
  }

  private async inspirePrompt(body: unknown): Promise<BridgeResponse> {
    const input = asRecord(body, true)
    const prompt = await this.deps.promptService.inspire({
      hasReferenceImages: 'hasReferenceImages' in input ? readBoolean(input.hasReferenceImages, 'hasReferenceImages') : undefined
    })
    this.notify('prompt')
    return { body: { prompt } }
  }

  private async enrichPrompt(body: unknown): Promise<BridgeResponse> {
    const input = asRecord(body)
    const prompt = await this.deps.promptService.enrich({
      prompt: readRequiredString(input.prompt, 'prompt'),
      hasReferenceImages: 'hasReferenceImages' in input ? readBoolean(input.hasReferenceImages, 'hasReferenceImages') : undefined
    })
    this.notify('prompt')
    return { body: { prompt } }
  }

  private prepareGeneration(input: CodexGenerateImageInput): {
    conversation: Conversation
    generateInput: GenerateImageInput
    references: ReferenceImage[]
    importedReferences: ImportedReference[]
  } {
    let conversation: Conversation | null
    if (input.conversationId) {
      conversation = this.deps.database.getConversation(input.conversationId)
      if (!conversation) throw new HttpError(404, 'Conversation not found.')
    } else {
      conversation = this.deps.database.listConversations()[0] || null
    }
    if (!conversation) {
      conversation = this.deps.database.createConversation()
    }

    if (input.clearReferences === true) {
      const retainedReferenceIds = new Set(input.referenceImageIds || [])
      for (const reference of conversation.referenceImages) {
        if (retainedReferenceIds.has(reference.id)) continue
        this.deps.database.removeReferenceFromConversation(conversation.id, reference.id)
      }
    }

    const importedReferences: ImportedReference[] = []
    for (const historyId of input.referenceHistoryIds || []) {
      const reference = this.deps.database.addHistoryImageAsReference(conversation.id, historyId)
      const source = this.deps.database.getHistory(historyId)
      importedReferences.push({
        ...reference,
        sourcePath: source?.filePath || '',
        sourceHistoryId: historyId
      })
    }

    for (const imagePath of input.referenceImagePaths || []) {
      const reference = this.importReferencePath(conversation.id, imagePath)
      importedReferences.push({
        ...reference,
        sourcePath: resolve(imagePath)
      })
    }

    const conversationReferences = this.deps.database.listConversationReferences(conversation.id)
    const baseReferenceIds =
      input.useConversationReferences === true && (input.referenceImageIds || []).length === 0 && importedReferences.length === 0
        ? conversationReferences.map((reference) => reference.id)
        : []
    const requestedReferenceIds = [
      ...(input.referenceImageIds || []),
      ...importedReferences.map((reference) => reference.id),
      ...baseReferenceIds
    ].filter((id, index, ids) => Boolean(id) && ids.indexOf(id) === index)

    const ratio = input.ratio ?? conversation.ratio
    const generateInput: GenerateImageInput = {
      conversationId: conversation.id,
      prompt: input.prompt,
      model: input.model?.trim() || conversation.model || this.deps.settings.getPublicSettings().defaultModel || DEFAULT_MODEL,
      ratio,
      size: input.size?.trim() || conversation.size || getDefaultImageSize(ratio),
      quality: input.quality ?? conversation.quality,
      n: input.n ?? conversation.n,
      outputFormat: input.outputFormat ?? conversation.outputFormat ?? DEFAULT_IMAGE_OUTPUT_FORMAT,
      outputCompression: input.outputCompression ?? conversation.outputCompression ?? undefined,
      background: input.background ?? conversation.background,
      moderation: input.moderation ?? conversation.moderation,
      stream: input.stream ?? conversation.stream,
      partialImages: input.partialImages ?? conversation.partialImages ?? undefined,
      inputFidelity: input.inputFidelity ?? conversation.inputFidelity ?? undefined,
      maxRetries: input.maxRetries ?? conversation.maxRetries ?? DEFAULT_IMAGE_MAX_RETRIES,
      generationTimeoutSeconds:
        input.generationTimeoutSeconds ?? conversation.generationTimeoutSeconds ?? DEFAULT_IMAGE_GENERATION_TIMEOUT_SECONDS,
      referenceImageIds: requestedReferenceIds
    }

    this.deps.database.updateConversation(conversation.id, {
      draftPrompt: input.prompt,
      title: input.title?.trim() || deriveTitle(conversation, input.prompt),
      model: generateInput.model,
      ratio: generateInput.ratio,
      size: generateInput.size,
      quality: generateInput.quality,
      n: generateInput.n,
      outputFormat: generateInput.outputFormat,
      outputCompression: generateInput.outputCompression ?? null,
      background: generateInput.background,
      moderation: generateInput.moderation,
      stream: generateInput.stream,
      partialImages: generateInput.partialImages ?? 0,
      inputFidelity: generateInput.inputFidelity ?? null,
      maxRetries: generateInput.maxRetries,
      generationTimeoutSeconds: generateInput.generationTimeoutSeconds
    })

    return {
      conversation: this.deps.database.getConversation(conversation.id) || conversation,
      generateInput,
      references: this.deps.database.listConversationReferences(conversation.id).filter((reference) =>
        requestedReferenceIds.includes(reference.id)
      ),
      importedReferences
    }
  }

  private importReferencePath(conversationId: string, imagePath: string): ReferenceImage {
    const resolved = resolve(imagePath)
    if (!existsSync(resolved) || !statSync(resolved).isFile()) {
      throw new HttpError(400, `Reference image file not found: ${imagePath}`)
    }
    const buffer = readFileSync(resolved)
    return this.deps.database.createReferenceImageFromBytes({
      conversationId,
      name: basename(resolved),
      mimeType: mimeTypeFromPath(resolved),
      data: buffer
    })
  }

  private requireHistory(id: string) {
    const item = this.deps.database.getHistory(id)
    if (!item) throw new HttpError(404, 'History item not found.')
    return item
  }

  private setCorsHeaders(request: IncomingMessage, response: ServerResponse): void {
    const origin = request.headers.origin
    if (!origin) return
    if (!isAllowedOrigin(origin, this.port)) {
      throw new HttpError(403, 'Codex bridge only accepts requests from local origins.')
    }
    response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    response.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS')
  }
}

function readCodexGenerateInput(body: unknown): CodexGenerateImageInput {
  const input = asRecord(body)
  const prompt = readRequiredString(input.prompt, 'prompt').trim()
  if (!prompt) throw new HttpError(400, 'prompt is required.')
  const ratio = readEnum(input.ratio, VALID_RATIOS, 'ratio', true)
  const quality = readEnum(input.quality, VALID_QUALITIES, 'quality', true)
  const outputFormat = readEnum(input.outputFormat, VALID_OUTPUT_FORMATS, 'outputFormat', true)
  const background = readEnum(input.background, VALID_BACKGROUNDS, 'background', true)
  const moderation = readEnum(input.moderation, VALID_MODERATIONS, 'moderation', true)
  const inputFidelity = readEnum(input.inputFidelity, VALID_INPUT_FIDELITIES, 'inputFidelity', true)
  return {
    prompt,
    conversationId: readOptionalString(input.conversationId, 'conversationId'),
    title: readOptionalString(input.title, 'title'),
    model: readOptionalString(input.model, 'model'),
    ratio,
    size: readOptionalString(input.size, 'size'),
    quality,
    n: input.n === undefined ? undefined : readInteger(input.n, 'n', 1, 10),
    outputFormat,
    outputCompression: input.outputCompression === undefined ? undefined : readInteger(input.outputCompression, 'outputCompression', 0, 100),
    background,
    moderation,
    stream: input.stream === undefined ? undefined : readBoolean(input.stream, 'stream'),
    partialImages: input.partialImages === undefined ? undefined : readInteger(input.partialImages, 'partialImages', 0, 3),
    inputFidelity,
    maxRetries: input.maxRetries === undefined ? undefined : readInteger(input.maxRetries, 'maxRetries', 0, 10),
    generationTimeoutSeconds:
      input.generationTimeoutSeconds === undefined
        ? undefined
        : readInteger(input.generationTimeoutSeconds, 'generationTimeoutSeconds', 1, 24 * 60 * 60),
    referenceImageIds: readOptionalStringArray(input.referenceImageIds, 'referenceImageIds'),
    referenceHistoryIds: readOptionalStringArray(input.referenceHistoryIds, 'referenceHistoryIds'),
    referenceImagePaths: readOptionalStringArray(input.referenceImagePaths, 'referenceImagePaths'),
    useConversationReferences:
      input.useConversationReferences === undefined
        ? undefined
        : readBoolean(input.useConversationReferences, 'useConversationReferences'),
    clearReferences: input.clearReferences === undefined ? undefined : readBoolean(input.clearReferences, 'clearReferences')
  }
}

function readCodexReeditInput(body: unknown): CodexReeditImageInput {
  const record = asRecord(body, true)
  const generateInput = readCodexGenerateInput({
    ...record,
    prompt: typeof record.prompt === 'string' && record.prompt.trim() ? record.prompt : 'placeholder'
  })
  return {
    ...generateInput,
    prompt: typeof record.prompt === 'string' ? record.prompt : undefined
  }
}

function asRecord(value: unknown, allowMissing = false): JsonRecord {
  if (value === undefined || value === null) {
    if (allowMissing) return {}
    throw new HttpError(400, 'JSON request body is required.')
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'JSON request body must be an object.')
  }
  return value as JsonRecord
}

function readRequiredString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be a string.`)
  return value
}

function readOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (value === null) return undefined
  return readRequiredString(value, field)
}

function readStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, `${field} must be an array of strings.`)
  return value.map((item, index) => {
    if (typeof item !== 'string') throw new HttpError(400, `${field}[${index}] must be a string.`)
    return item
  })
}

function readOptionalStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined
  return readStringArray(value, field)
}

function readInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new HttpError(400, `${field} must be a number.`)
  const next = Math.trunc(value)
  if (next < min || next > max) throw new HttpError(400, `${field} must be between ${min} and ${max}.`)
  return next
}

function readNullableInteger(value: unknown, field: string, min: number, max: number): number | null {
  if (value === null || value === undefined) return null
  return readInteger(value, field, min, max)
}

function readBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new HttpError(400, `${field} must be a boolean.`)
  return value
}

function readEnum<T extends string>(value: unknown, values: readonly T[], field: string, optional = false): T | undefined {
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined
    throw new HttpError(400, `${field} is required.`)
  }
  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw new HttpError(400, `${field} must be one of: ${values.join(', ')}.`)
  }
  return value as T
}

function parseOptionalBooleanQuery(value: string | null): boolean | undefined {
  if (value === null || value === '') return undefined
  if (value === 'true' || value === '1') return true
  if (value === 'false' || value === '0') return false
  throw new HttpError(400, 'favoritesOnly must be true or false.')
}

function parseOptionalIntegerQuery(value: string | null, field: string, min: number, max: number): number | undefined {
  if (value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new HttpError(400, `${field} must be a number.`)
  const next = Math.trunc(parsed)
  if (next < min || next > max) throw new HttpError(400, `${field} must be between ${min} and ${max}.`)
  return next
}

function enrichHistoryItem<T extends { id: string; filePath: string | null }>(item: T, port: number): T & {
  fileUrl: string | null
  bridgeFileUrl: string
} {
  return {
    ...item,
    fileUrl: item.filePath ? pathToFileURL(item.filePath).toString() : null,
    bridgeFileUrl: `http://${CODEX_BRIDGE_HOST}:${port}/images/${encodeURIComponent(item.id)}/file`
  }
}

function deriveTitle(conversation: Conversation, prompt: string): string {
  if (conversation.title.trim() && conversation.draftPrompt.trim()) return conversation.title
  const compact = prompt.replace(/\s+/g, ' ').trim()
  return compact.length > 18 ? `${compact.slice(0, 18)}...` : compact || conversation.title
}

function trimTrailingSlash(path: string): string {
  if (path.length > 1 && path.endsWith('/')) return path.slice(0, -1)
  return path
}

function extractPathId(path: string, prefix: string, suffix: string): string {
  if (!path.startsWith(prefix) || (suffix && !path.endsWith(suffix))) {
    throw new HttpError(404, 'Route not found.')
  }
  const encoded = path.slice(prefix.length, suffix ? -suffix.length : undefined)
  const id = decodeURIComponent(encoded)
  if (!id) throw new HttpError(400, 'Image id is required.')
  return id
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  if (request.method === 'GET' || request.method === 'DELETE' || request.method === 'OPTIONS') return undefined
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_REQUEST_BYTES) throw new HttpError(413, 'Request body is too large.')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return undefined
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.')
  }
}

function writeResponse(response: ServerResponse, result: BridgeResponse): void {
  const status = result.status || 200
  for (const [name, value] of Object.entries(result.headers || {})) {
    response.setHeader(name, value)
  }
  if (result.rawBody !== undefined) {
    response.writeHead(status)
    response.end(result.rawBody)
    return
  }
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.writeHead(status)
  response.end(JSON.stringify(result.body ?? { ok: true }, null, 2))
}

function mimeTypeFromPath(filePath: string): string {
  const extension = extname(filePath).toLowerCase()
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg'
  if (extension === '.webp') return 'image/webp'
  return 'image/png'
}

function isAllowedOrigin(origin: string, port: number): boolean {
  if (DEFAULT_ALLOWED_ORIGINS.has(origin)) return true
  return origin === `http://${CODEX_BRIDGE_HOST}:${port}`
    || origin === `http://localhost:${port}`
    || /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin)
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'HttpError'
  }
}
