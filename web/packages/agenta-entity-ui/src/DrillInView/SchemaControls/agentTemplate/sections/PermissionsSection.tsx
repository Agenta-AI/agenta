import {ShieldCheckIcon} from "@phosphor-icons/react"

import {PermissionPolicySelect} from "../PermissionPolicySelect"

import type {AgentTemplateT, ModelHarness, SectionResult} from "./types"

export interface PermissionsSectionParams {
    t: AgentTemplateT
    mh: ModelHarness
    disabled?: boolean
}

/** The agent-wide permission policy (`runner.permissions.default`). */
export const permissionsSection = ({t, mh, disabled}: PermissionsSectionParams): SectionResult => {
    const {policy} = mh
    if (!policy) return false
    return {
        key: "permissions",
        icon: <ShieldCheckIcon className="in-data-[phone-scale]:[translate:0_0.95%]" />,
        title: t("entityUi.agentTemplate.permissions"),
        phoneSummary: policy.label,
        content: (
            <PermissionPolicySelect
                value={policy.value}
                onChange={policy.onChange}
                options={policy.options}
                disabled={disabled}
                aria-label={t("entityUi.agentTemplate.permissions")}
                variant="group"
            />
        ),
    }
}
