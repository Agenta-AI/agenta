/** "Attach a secret" while its opening choice waits for the vault: the shape of the loaded fields. */
import {FieldSkeleton} from "@agenta/ui/composed"

export const SecretAttachSkeleton = ({
    creating = false,
    owner = false,
}: {
    /** Draws Name and Value under Secret, as "Create new secret" does. */
    creating?: boolean
    /** Draws "Who can use it" of a new secret. */
    owner?: boolean
}) => (
    <div className="flex flex-col gap-4" data-testid="secret-attach-skeleton">
        <FieldSkeleton />
        {creating ? (
            <>
                <FieldSkeleton />
                <FieldSkeleton />
                {owner ? <FieldSkeleton control="scope" /> : null}
            </>
        ) : null}
        <FieldSkeleton />
    </div>
)
