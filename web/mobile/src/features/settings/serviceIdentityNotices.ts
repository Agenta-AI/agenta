import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {atomWithStorage} from "jotai/utils"

/** What migration `oss000000073` (the key conversion) writes on each account it makes. */
const CONVERTED = {namePrefix: "API keys of ", description: "Made from old API keys"}

const isConverted = (account: ServiceAccount) =>
    account.name.startsWith(CONVERTED.namePrefix) && account.description === CONVERTED.description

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
export const convertedAccounts = (accounts: ServiceAccount[]) => accounts.filter(isConverted)

/** The account the update made from this person's old keys in the project, if any. */
export const ownConvertedAccount = (
    accounts: ServiceAccount[],
    me: {id?: string | null; email?: string | null} | null,
) =>
    me?.id && me.email
        ? accounts.find(
              (account) =>
                  isConverted(account) &&
                  account.created_by_id === me.id &&
                  account.name === `${CONVERTED.namePrefix}${me.email}`,
          )
        : undefined

/** When the update ran: the earliest converted account's creation. */
export const conversionDate = (accounts: ServiceAccount[]) =>
    convertedAccounts(accounts)
        .map((account) => account.created_at ?? "")
        .filter(Boolean)
        .sort()[0]
