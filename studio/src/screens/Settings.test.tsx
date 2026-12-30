import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  connections: [] as unknown[],
  addConnection: vi.fn(),
  testConnection: vi.fn(),
  removeConnection: vi.fn(),
  updateSettings: vi.fn(),
  settings: { markTags: ['Goal'] } as { markTags: string[]; liveMarginMs?: number; replayLengths?: number[] },
  config: { liveMarginMs: 2000 as number | null },
  storage: [] as unknown[],
  createStorage: vi.fn(),
  updateStorage: vi.fn(),
  deleteStorage: vi.fn(),
  testStorage: vi.fn(),
}))
vi.mock('../state/storage', () => ({
  fetchStorageConnections: vi.fn(async () => h.storage),
  createStorageConnection: h.createStorage,
  updateStorageConnection: h.updateStorage,
  deleteStorageConnection: h.deleteStorage,
  testStorageConnection: h.testStorage,
}))
vi.mock('../lib/graphicsApi', () => ({ graphicsApi: { list: vi.fn(async () => [{ id: 'gfx-1', name: 'Score bug', address: 'https://graphics.test/score' }]) } }))
vi.mock('../lib/api', () => ({ api: vi.fn(async () => h.config) }))
vi.mock('../state/store', () => ({
  useData: () => ({ settings: h.settings, store: { status: 'ok', streams: [{}, {}] }, connections: h.connections, connectionId: 'default' }),
  actions: { updateSettings: h.updateSettings, clearStudioData: vi.fn(), addConnection: h.addConnection, testConnection: h.testConnection, removeConnection: h.removeConnection },
}))

import { api } from '../lib/api'
import { SettingsScreen } from './Settings'

const def = { id: 'default', name: 'Default', gatewayUrl: 'https://a.eyevinn-tams-gateway.auto.prod.osaas.io', oscServiceId: 'eyevinn-tams-gateway', readOnly: true, createdAt: null }
const dev = { id: 'tamsconn-1', name: 'Dev store', gatewayUrl: 'https://b.eyevinn-tams-gateway.auto.prod-se.osaas.io', oscServiceId: 'eyevinn-tams-gateway', readOnly: false, createdAt: 'x' }

beforeEach(() => {
  h.connections = [def, dev]
  h.settings = { markTags: ['Goal'] }
  h.config = { liveMarginMs: 2000 }
  h.updateSettings.mockReset()
  h.addConnection.mockReset().mockResolvedValue(dev)
  h.testConnection.mockReset().mockResolvedValue({ ok: true, latencyMs: 43 })
  h.removeConnection.mockReset().mockResolvedValue(undefined)
  h.storage = []
  h.createStorage.mockReset().mockResolvedValue({})
  h.updateStorage.mockReset().mockResolvedValue({})
  h.deleteStorage.mockReset().mockResolvedValue(undefined)
  h.testStorage.mockReset().mockResolvedValue({ ok: true, latencyMs: 12 })
})
afterEach(cleanup)

describe('the settings screen', () => {
  it('shows the stores and the mark tags, and no Integrations block', () => {
    render(<SettingsScreen />)
    expect(screen.getByRole('heading', { name: 'TAMS stores' })).toBeTruthy()
    expect(screen.getByText('Goal')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Integrations' })).toBeNull()
    expect(screen.queryByText(/Link Open Live/)).toBeNull()
  })
})

describe('the Graphics tab', () => {
  it('opens the list of graphics', async () => {
    render(<SettingsScreen />)
    expect(screen.queryByText('Score bug')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Graphics' }))
    expect(screen.getByRole('heading', { name: 'Graphics' })).toBeTruthy()
    expect(await screen.findByText('Score bug')).toBeTruthy()
    expect(screen.getByRole('form', { name: 'Add a graphic' })).toBeTruthy()
  })
})

describe('the live margin setting', () => {
  const field = () => screen.getByLabelText('Live margin (ms)') as HTMLInputElement

  it('shows the backend default and the note on segment lengths', async () => {
    render(<SettingsScreen />)
    expect(screen.getByRole('heading', { name: 'Live margin' })).toBeTruthy()
    await waitFor(() => expect(field().placeholder).toBe('2000'))
    expect(screen.getByText(/as set where the backend runs/)).toBeTruthy()
    expect(screen.getByText(/0\.5 s segments we do not recommend a margin under 800 ms, and with 1 s segments not under 1500 ms/)).toBeTruthy()
  })

  it('says Strom chooses when the backend sends no margin', async () => {
    h.config = { liveMarginMs: null }
    render(<SettingsScreen />)
    await waitFor(() => expect(field().placeholder).toBe('Chosen by Strom'))
  })

  it('saves a margin typed in, and refuses one out of range or not a number', async () => {
    render(<SettingsScreen />)
    fireEvent.change(field(), { target: { value: '1500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(h.updateSettings).toHaveBeenCalledWith({ liveMarginMs: 1500 })
    h.updateSettings.mockClear()
    for (const bad of ['20000', '-5', 'abc', '1.5']) {
      fireEvent.change(field(), { target: { value: bad } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(screen.getByRole('alert').textContent).toMatch(/whole milliseconds, 0 to 10000/)
    }
    expect(h.updateSettings).not.toHaveBeenCalled()
  })

  it('goes back to the default', () => {
    h.settings = { markTags: ['Goal'], liveMarginMs: 1200 }
    render(<SettingsScreen />)
    expect(field().value).toBe('1200')
    fireEvent.click(screen.getByRole('button', { name: 'Use the default' }))
    expect(h.updateSettings).toHaveBeenCalledWith({ liveMarginMs: undefined })
    expect(field().value).toBe('')
  })
})

describe('the logo', () => {
  it('shows the Open Replay wordmark at the top of the page', () => {
    render(<SettingsScreen />)
    const logo = screen.getByRole('img', { name: 'Open Replay' })
    expect(logo.getAttribute('src')).toBe('/wordmark-light.svg')
  })
})

describe('the TAMS stores', () => {
  it('lists each store with its address, marks the Default one, and shows the one being read', () => {
    render(<SettingsScreen />)
    expect(screen.getByText('Dev store')).toBeTruthy()
    expect(screen.getByText('https://b.eyevinn-tams-gateway.auto.prod-se.osaas.io')).toBeTruthy()
    expect(screen.getAllByText('Default').length).toBeGreaterThan(0)
    expect(screen.getByText('Showing · 2 sources')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete Default' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete Dev store' })).toBeTruthy()
  })

  it('tests a store and says how it answered, or why not', async () => {
    render(<SettingsScreen />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Test' })[1]!)
    expect(await screen.findByText('Works (43 ms)')).toBeTruthy()
    h.testConnection.mockResolvedValue({ ok: false, error: 'the store answered 403 for /flows?limit=1' })
    fireEvent.click(screen.getAllByRole('button', { name: 'Test' })[0]!)
    expect(await screen.findByText('the store answered 403 for /flows?limit=1')).toBeTruthy()
  })

  it('adds a store, and shows why the backend refused one', async () => {
    render(<SettingsScreen />)
    const add = screen.getByRole('button', { name: 'Add store' }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New' } })
    fireEvent.change(screen.getByLabelText('Gateway address'), { target: { value: 'https://example.com' } })
    h.addConnection.mockRejectedValueOnce(new Error('Only an OSC gateway of eyevinn-tams-gateway is accepted'))
    fireEvent.click(add)
    expect((await screen.findByRole('alert')).textContent).toContain('Only an OSC gateway')
    fireEvent.change(screen.getByLabelText('Gateway address'), { target: { value: 'https://c.eyevinn-tams-gateway.auto.prod.osaas.io' } })
    fireEvent.click(add)
    await waitFor(() => expect(h.addConnection).toHaveBeenLastCalledWith('New', 'https://c.eyevinn-tams-gateway.auto.prod.osaas.io'))
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(''))
  })

  it('asks before it deletes a store, and shows why one could not be deleted', async () => {
    h.removeConnection.mockRejectedValueOnce(new Error('1 replay is made on this connection. Delete them first.'))
    const { container } = render(<SettingsScreen />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Dev store' }))
    expect(h.removeConnection).not.toHaveBeenCalled()
    fireEvent.click(within(container.querySelector('.confirm') as HTMLElement).getByRole('button', { name: 'Delete store' }))
    expect((await screen.findByRole('alert')).textContent).toContain('1 replay is made on this connection')
    expect(h.removeConnection).toHaveBeenCalledWith('tamsconn-1')
  })

  it('says how to set one when there are none', () => {
    h.connections = []
    render(<SettingsScreen />)
    expect(screen.getByText(/No store is set/)).toBeTruthy()
  })
})

describe('the replay and clip lengths setting', () => {
  const boxes = () => screen.getAllByLabelText(/^Length \d+$/) as HTMLInputElement[]
  const save = () => screen.getByRole('button', { name: 'Save lengths' }) as HTMLButtonElement

  it('sits between the tags card and the live margin card, and shows the default list', () => {
    render(<SettingsScreen />)
    const heads = screen.getAllByRole('heading', { level: 2 }).map((x) => x.textContent)
    const i = heads.indexOf('Replay and clip lengths')
    expect(heads[i - 1]).toBe('Tags for marks and clips')
    expect(heads[i + 1]).toBe('Live margin')
    expect(boxes().map((b) => b.value)).toEqual(['5', '10', '15', '30'])
  })

  it('shows the saved list', () => {
    h.settings = { markTags: [], replayLengths: [3, 9] }
    render(<SettingsScreen />)
    expect(boxes().map((b) => b.value)).toEqual(['3', '9'])
  })

  it('enables Save only when something changed', () => {
    render(<SettingsScreen />)
    expect(save().disabled).toBe(true)
    fireEvent.change(boxes()[3]!, { target: { value: '20' } })
    expect(save().disabled).toBe(false)
    fireEvent.change(boxes()[3]!, { target: { value: '30' } })
    expect(save().disabled).toBe(true)
  })

  it('removes a length and adds one, then saves them ascending', () => {
    render(<SettingsScreen />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove length 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add a length' }))
    fireEvent.change(boxes()[3]!, { target: { value: '2' } })
    fireEvent.click(save())
    expect(h.updateSettings).toHaveBeenCalledWith({ replayLengths: [2, 10, 15, 30] })
  })

  it('shows an error for bad input and does not apply it', () => {
    render(<SettingsScreen />)
    for (const bad of ['0', '121', 'x', '']) {
      fireEvent.change(boxes()[0]!, { target: { value: bad } })
      fireEvent.click(save())
      expect(screen.getByRole('alert').textContent).toMatch(/whole number of seconds/)
    }
    fireEvent.change(boxes()[0]!, { target: { value: '10' } })
    fireEvent.click(save())
    expect(screen.getByRole('alert').textContent).toMatch(/only be used once/)
    expect(h.updateSettings).not.toHaveBeenCalled()
  })

  it('refuses no lengths and more than six', () => {
    render(<SettingsScreen />)
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: 'Remove length 1' }))
    fireEvent.click(save())
    expect(screen.getByRole('alert').textContent).toMatch(/1 to 6/)
    for (let i = 0; i < 7; i++) fireEvent.click(screen.getByRole('button', { name: 'Add a length' }))
    fireEvent.click(save())
    expect(screen.getByRole('alert').textContent).toMatch(/1 to 6/)
    expect(h.updateSettings).not.toHaveBeenCalled()
  })
})

describe('the Storage panel', () => {
  const minio = { id: 'storageconn-1', name: 'Archive MinIO', endpoint: 'minio.example.com:9000', useSsl: true, region: 'eu-north-1', accessKey: 'AKIATEST', secretKeySet: true, bucket: 'replays', prefix: 'clips/', createdAt: 'x' }
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

  it('is next to the TAMS stores and lists a connection without any secret', async () => {
    h.storage = [minio]
    render(<SettingsScreen />)
    expect(screen.getByRole('heading', { name: 'Storage' })).toBeTruthy()
    expect(await screen.findByText('Archive MinIO')).toBeTruthy()
    expect(screen.getByText('https://minio.example.com:9000/replays/clips/')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/secretKey/)
  })

  it('adds a connection with every field, the secret key typed into a password field', async () => {
    render(<SettingsScreen />)
    const secret = screen.getByLabelText('Secret key') as HTMLInputElement
    expect(secret.type).toBe('password')
    type('Storage name', 'Archive MinIO')
    type('Endpoint', 'minio.example.com:9000')
    type('Access key', 'AKIATEST')
    type('Secret key', 'hunter2-secret')
    type('Default bucket', 'replays')
    type('Prefix (optional)', 'clips/')
    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }))
    await waitFor(() => expect(h.createStorage).toHaveBeenCalledTimes(1))
    expect(h.createStorage).toHaveBeenCalledWith({ name: 'Archive MinIO', endpoint: 'minio.example.com:9000', useSsl: true, region: 'us-east-1', accessKey: 'AKIATEST', secretKey: 'hunter2-secret', bucket: 'replays', prefix: 'clips/' })
    // The secret does not stay in the form after the save.
    await waitFor(() => expect((screen.getByLabelText('Secret key') as HTMLInputElement).value).toBe(''))
  })

  it('needs a secret key to add, and shows the refusal from the API', async () => {
    h.createStorage.mockRejectedValue(new Error('The endpoint is a private address. Add it to TRUSTED_STORAGE_HOSTS.'))
    render(<SettingsScreen />)
    type('Storage name', 'x')
    type('Endpoint', '10.0.0.5:9000')
    type('Access key', 'k')
    type('Default bucket', 'replays')
    expect((screen.getByRole('button', { name: 'Add connection' }) as HTMLButtonElement).disabled).toBe(true)
    type('Secret key', 's')
    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/TRUSTED_STORAGE_HOSTS/)
  })

  it('edits with an empty secret field and sends no secret when it stays empty', async () => {
    h.storage = [minio]
    render(<SettingsScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Archive MinIO' }))
    const secret = screen.getByLabelText('Secret key') as HTMLInputElement
    expect(secret.value).toBe('')
    expect(secret.placeholder).toMatch(/keep the stored key/)
    expect((screen.getByLabelText('Access key') as HTMLInputElement).value).toBe('AKIATEST')
    type('Default bucket', 'other')
    fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
    await waitFor(() => expect(h.updateStorage).toHaveBeenCalledTimes(1))
    const [id, input] = h.updateStorage.mock.calls[0]!
    expect(id).toBe('storageconn-1')
    expect(input).toMatchObject({ bucket: 'other', accessKey: 'AKIATEST' })
    expect(input.secretKey).toBeFalsy()
  })

  it('tests a connection and shows the message that comes back', async () => {
    h.storage = [minio]
    h.testStorage.mockResolvedValueOnce({ ok: false, error: 'The bucket replays does not exist (NoSuchBucket).' })
    render(<SettingsScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Test Archive MinIO' }))
    expect((await screen.findByText(/NoSuchBucket/)).textContent).toMatch(/does not exist/)
    fireEvent.click(screen.getByRole('button', { name: 'Test Archive MinIO' }))
    expect(await screen.findByText('Works (12 ms)')).toBeTruthy()
  })

  it('deletes a connection after a confirmation', async () => {
    h.storage = [minio]
    render(<SettingsScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Archive MinIO' }))
    fireEvent.click(within(screen.getByText('Delete this connection?').parentElement!).getByRole('button', { name: 'Delete connection' }))
    await waitFor(() => expect(h.deleteStorage).toHaveBeenCalledWith('storageconn-1'))
  })
})

describe('the audio transition defaults (#309)', () => {
  const saved = { type: 'mix', durationMs: 200, alignment: 'centred', offsetMs: 0, curve: 'equalPower', fadeInMs: 0, fadeOutMs: 0 }
  const serve = (refuse?: string, transitions = false) =>
    vi.mocked(api).mockImplementation((async (path: string, init?: { method?: string; json?: object }) => {
      if (path === '/settings/audio-transition/support') return { transitions }
      if (path !== '/settings/audio-transition') return h.config
      if (init?.method === 'PATCH' && refuse) throw new Error(refuse)
      return { ...saved, ...init?.json }
    }) as typeof api)
  const patches = () => vi.mocked(api).mock.calls.filter((c) => c[1]?.method === 'PATCH').map((c) => c[1]!.json)
  const section = () => within(screen.getByRole('region', { name: 'Audio transitions' }))
  const field = (label: string) => section().getByLabelText(label) as HTMLInputElement
  const type = (label: string, value: string) => {
    fireEvent.change(field(label), { target: { value } })
    fireEvent.blur(field(label))
  }
  afterEach(() => vi.mocked(api).mockReset().mockImplementation((async () => h.config) as typeof api))

  it('shows every setting with a label, says they are for new playlists, and saves only what is changed', async () => {
    vi.mocked(api).mockClear()
    serve()
    render(<SettingsScreen />)
    await waitFor(() => expect(field('Duration (ms)').value).toBe('200'))
    expect(section().getByText(/used for new playlists/)).toBeTruthy()
    await waitFor(() => expect(screen.getByText('Note: the sound plays without these transitions for now.')).toBeTruthy())
    fireEvent.change(field('Transition type'), { target: { value: 'cut' } })
    expect(field('Duration (ms)').disabled).toBe(false)
    type('Playlist fade-in (ms)', '400')
    type('Playlist fade-out (ms)', '600')
    fireEvent.click(section().getByRole('button', { name: 'More' }))
    expect(field('Crossfade curve').disabled).toBe(false)
    fireEvent.change(field('Alignment'), { target: { value: 'end' } })
    type('Offset (ms)', '-2000')
    await waitFor(() => expect(patches()).toEqual([{ type: 'cut' }, { fadeInMs: 400 }, { fadeOutMs: 600 }, { alignment: 'end' }, { offsetMs: -2000 }]))
  })

  it('does not show the note when Strom has transitions', async () => {
    vi.mocked(api).mockClear()
    serve(undefined, true)
    render(<SettingsScreen />)
    await waitFor(() => expect(field('Duration (ms)').value).toBe('200'))
    expect(vi.mocked(api).mock.calls.some((c) => c[0] === '/settings/audio-transition/support')).toBe(true)
    expect(screen.queryByText(/plays without these transitions/)).toBeNull()
  })

  it('does not save a value outside the limits, and says why; a refusal by the API puts the value back', async () => {
    vi.mocked(api).mockClear()
    serve('durationMs must be at most 2000')
    render(<SettingsScreen />)
    await waitFor(() => expect(field('Duration (ms)').value).toBe('200'))
    type('Duration (ms)', 'abc')
    expect(section().getByRole('alert').textContent).toBe('Duration: type whole milliseconds, 0 to 2000.')
    expect(patches()).toEqual([])
    type('Duration (ms)', '300')
    await waitFor(() => expect(section().getByText('Not saved: durationMs must be at most 2000')).toBeTruthy())
    expect(field('Duration (ms)').value).toBe('200')
  })
})

describe('the video transition defaults (#331)', () => {
  const saved = { type: 'cut', durationMs: 400, alignment: 'centred', curve: 'linear', fadeColour: '#000000', wipeDirection: 'leftToRight', fadeInMs: 0, fadeOutMs: 0 }
  const serve = (refuse?: string, transitions = false) =>
    vi.mocked(api).mockImplementation((async (path: string, init?: { method?: string; json?: object }) => {
      if (path === '/settings/video-transition/support') return { transitions }
      if (path !== '/settings/video-transition') return h.config
      if (init?.method === 'PATCH' && refuse) throw new Error(refuse)
      return { ...saved, ...init?.json }
    }) as typeof api)
  const patches = () => vi.mocked(api).mock.calls.filter((c) => c[1]?.method === 'PATCH').map((c) => [c[0], c[1]!.json])
  const section = () => within(screen.getByRole('region', { name: 'Video transitions' }))
  const field = (label: string) => section().getByLabelText(label) as HTMLInputElement
  const type = (label: string, value: string) => {
    fireEvent.change(field(label), { target: { value } })
    fireEvent.blur(field(label))
  }
  afterEach(() => vi.mocked(api).mockReset().mockImplementation((async () => h.config) as typeof api))

  it('does not show the note when Strom has video transitions (#332)', async () => {
    vi.mocked(api).mockClear()
    serve(undefined, true)
    render(<SettingsScreen />)
    await waitFor(() => expect(field('Duration (ms)').value).toBe('400'))
    expect(vi.mocked(api).mock.calls.some((c) => c[0] === '/settings/video-transition/support')).toBe(true)
    expect(screen.queryByText(/picture cuts between the clips/)).toBeNull()
  })

  it('shows type and duration first and the rest behind More, always editable, and saves only what is changed', async () => {
    vi.mocked(api).mockClear()
    serve()
    render(<SettingsScreen />)
    await waitFor(() => expect(field('Duration (ms)').value).toBe('400'))
    expect(section().getByText(/used for new playlists/)).toBeTruthy()
    await waitFor(() => expect(section().getByText('Note: the picture cuts between the clips for now.')).toBeTruthy())
    expect(section().queryByLabelText('Fade colour')).toBeNull()
    fireEvent.click(section().getByRole('button', { name: 'More' }))
    for (const label of ['Duration (ms)', 'Alignment', 'Curve', 'Fade colour', 'Wipe direction']) expect(field(label).disabled).toBe(false)
    fireEvent.change(field('Transition type'), { target: { value: 'mix' } })
    type('Duration (ms)', '600')
    fireEvent.change(field('Alignment'), { target: { value: 'end' } })
    fireEvent.change(field('Fade colour'), { target: { value: '#ffffff' } })
    fireEvent.change(field('Wipe direction'), { target: { value: 'rightToLeft' } })
    type('Playlist fade-in (ms)', '100')
    type('Playlist fade-out (ms)', '200')
    await waitFor(() =>
      expect(patches()).toEqual(
        [{ type: 'mix' }, { durationMs: 600 }, { alignment: 'end' }, { fadeColour: '#ffffff' }, { wipeDirection: 'rightToLeft' }, { fadeInMs: 100 }, { fadeOutMs: 200 }].map((p) => ['/settings/video-transition', p]),
      ),
    )
  })

  it('does not save a value outside the limits, and says why; a refusal by the API puts the value back', async () => {
    vi.mocked(api).mockClear()
    serve('fadeColour: a colour as #rrggbb')
    render(<SettingsScreen />)
    await waitFor(() => expect(field('Duration (ms)').value).toBe('400'))
    type('Duration (ms)', '-1')
    expect(section().getByRole('alert').textContent).toBe('Duration: type whole milliseconds, 0 to 2000.')
    expect(patches()).toEqual([])
    fireEvent.click(section().getByRole('button', { name: 'More' }))
    fireEvent.change(field('Fade colour'), { target: { value: '#ff0000' } })
    await waitFor(() => expect(section().getByText('Not saved: fadeColour: a colour as #rrggbb')).toBeTruthy())
    expect(field('Fade colour').value).toBe('#000000')
  })
})
