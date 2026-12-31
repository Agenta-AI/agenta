/** A volume in memory behind the mounts client and the upload call, for tests of the explorer. */
import {vi} from "vitest"

export const MOUNT = {id: "mount-1", slug: "cwd", name: "cwd"}

interface ListRequest {
    path?: string
    read?: string
    depth?: number
    git_aware?: boolean
}

export const createVolume = () => {
    /** Path to text; a folder's path ends with "/". */
    const entries = new Map<string, string>()
    const fail = {list: false, delete: false, upload: false}
    const refuse = (off: boolean) => {
        if (off) throw Object.assign(new Error("Status code: 500"), {statusCode: 500})
    }

    const list = ({path = "", depth}: ListRequest) => {
        const prefix = path ? `${path.replace(/\/$/, "")}/` : ""
        const files = new Map<string, object>()
        for (const [at, text] of entries) {
            if (!at.startsWith(prefix) || at === prefix) continue
            const rest = at.slice(prefix.length)
            const [first] = rest.split("/")
            const nested = rest.includes("/")
            if (depth === 1 && nested) {
                files.set(prefix + first, {path: prefix + first, size: 0, is_folder: true})
            } else if (!at.endsWith("/")) files.set(at, {path: at, size: text.length, mtime: 1})
        }
        return {
            count: files.size,
            total: files.size,
            total_capped: false,
            files: [...files.values()],
        }
    }

    const client = {
        getMountFiles: vi.fn(async (request: ListRequest) => {
            if (request.read !== undefined)
                return {count: 1, files: [], content: entries.get(request.read) ?? null}
            refuse(fail.list)
            return list(request)
        }),
        downloadMountFile: vi.fn(async ({path}: {path: string}) => ({
            blob: async () => new Blob([entries.get(path) ?? ""]),
        })),
        createMountFolder: vi.fn(async ({path}: {path: string}) => {
            entries.set(`${path}/`, "")
        }),
        deleteMountFile: vi.fn(async ({path}: {path: string}) => {
            refuse(fail.delete)
            for (const at of [...entries.keys()])
                if (at === path || at.startsWith(`${path}/`)) entries.delete(at)
        }),
    }
    const upload = vi.fn(async (_url: string, form: FormData, config: {params: {path: string}}) => {
        refuse(fail.upload)
        const file = form.get("file")
        entries.set(config.params.path, file instanceof Blob ? await readText(file) : "")
    })
    return {
        entries,
        fail,
        client,
        upload,
        reset: (files: Record<string, string>) => {
            entries.clear()
            Object.assign(fail, {list: false, delete: false, upload: false})
            for (const [at, text] of Object.entries(files)) entries.set(at, text)
        },
    }
}

/** jsdom's Blob has no `text()`. */
const readText = (blob: Blob): Promise<string> =>
    new Promise((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.readAsText(blob)
    })
