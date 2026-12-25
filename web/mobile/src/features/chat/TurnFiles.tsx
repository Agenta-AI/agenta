import {DriveFileCard} from "@agenta/entity-ui/drive"

import type {TurnFile} from "./turnFileList"

export const TurnFiles = ({files}: {files: TurnFile[]}) =>
    files.length ? (
        <div className="flex flex-col gap-2">
            {files.map((file) =>
                file.op === "link" ? (
                    <DriveFileCard key={file.path} path={file.path} listedOnly />
                ) : (
                    <DriveFileCard key={file.path} path={file.path} op={file.op} />
                ),
            )}
        </div>
    ) : null
