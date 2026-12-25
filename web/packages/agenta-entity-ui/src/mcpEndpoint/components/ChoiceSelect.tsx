import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@agenta/ui/ui"

const keysOf = <T extends string>(options: Record<T, string>) => Object.keys(options) as T[]

/** A select over a fixed set of labelled values. `Field` hands it the id its label points at. */
export const ChoiceSelect = <T extends string>({
    value,
    options,
    disabled,
    onChange,
    id,
}: {
    value: T
    options: Record<T, string>
    disabled?: boolean
    onChange: (value: T) => void
    id?: string
}) => (
    <Select
        value={value}
        onValueChange={(next) => {
            const picked = keysOf(options).find((option) => option === next)
            if (picked) onChange(picked)
        }}
    >
        <SelectTrigger id={id} className="w-full" disabled={disabled}>
            <SelectValue />
        </SelectTrigger>
        <SelectContent>
            {keysOf(options).map((option) => (
                <SelectItem key={option} value={option}>
                    {options[option]}
                </SelectItem>
            ))}
        </SelectContent>
    </Select>
)
