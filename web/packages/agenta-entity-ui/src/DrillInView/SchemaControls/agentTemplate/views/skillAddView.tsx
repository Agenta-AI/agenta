import {defineView} from "@agenta/ui/view-stack"

import {AddSkillsSkeleton, NewSkillSkeleton} from "../../SkillSkeletons"

import {lazyView} from "./lazyView"

export type SkillAddViewParams = Record<string, never>

/** "Add skills": each "+" adds the skill to the agent at once; "New" opens the view below. */
export const skillAddView = defineView<SkillAddViewParams>({
    id: "agent.skill.add",
    apply: "immediate",
    section: "skills",
    Component: lazyView(() => import("./SkillAddViewBody"), <AddSkillsSkeleton />),
})

/** "New skill": hands back the `@ag.embed` entry of each skill it made. */
export const skillAddNewView = defineView<SkillAddViewParams, Record<string, unknown>[]>({
    id: "agent.skill.add.new",
    apply: "on_save",
    section: "skills",
    Component: lazyView<SkillAddViewParams, Record<string, unknown>[]>(
        () => import("./SkillAddViewBody").then((module) => ({default: module.SkillNewViewBody})),
        <NewSkillSkeleton />,
    ),
})
