/** "Attach a secret" while its opening choice waits for the vault. */
import {FieldSkeleton} from "@agenta/ui/composed"

/** Secret and Environment variable: the fields that every opening has. */
export const SecretAttachSkeleton = () => (
    <div className="flex flex-col gap-4" data-testid="secret-attach-skeleton">
        <FieldSkeleton />
        <FieldSkeleton />
    </div>
)
