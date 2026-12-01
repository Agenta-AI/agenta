import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {atomWithStorage} from "jotai/utils"

/** The update named each converted account "API keys of {email}"; nothing else marks it. */
const CONVERTED_PREFIX = "API keys of "

/** Closed once per browser: the notice on Service accounts that old keys moved there. */
export const serviceAccountsNoticeClosedAtom = atomWithStorage(
    "agenta:notice:service-accounts-moved",
    false,
)

/** Closed once per browser: the notice on Personal API keys that the reader's old keys moved. */
export const personalKeysNoticeClosedAtom = atomWithStorage(
    "agenta:notice:personal-keys-moved",
    false,
)

/** The accounts the update made from old keys. */
export const convertedAccounts = (accounts: ServiceAccount[]) =>
    accounts.filter((account) => account.name.startsWith(CONVERTED_PREFIX))

/** The account the update made from this person's old keys in the project, if any. */
export const ownConvertedAccount = (
    accounts: ServiceAccount[],
    me: {id?: string | null; email?: string | null} | null,
) =>
    me?.id && me.email
        ? accounts.find(
              (account) =>
                  account.created_by_id === me.id &&
                  account.name === `${CONVERTED_PREFIX}${me.email}`,
          )
        : undefined

/** When the update ran: the earliest converted account's creation. */
export const conversionDate = (accounts: ServiceAccount[]) =>
    convertedAccounts(accounts)
        .map((account) => account.created_at ?? "")
        .filter(Boolean)
        .sort()[0]
