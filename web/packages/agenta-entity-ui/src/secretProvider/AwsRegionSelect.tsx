import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@agenta/ui/ui"

/** What a new connection starts on. */
export const DEFAULT_AWS_REGION = "us-east-1"

const AWS_REGIONS = [
    "us-east-1",
    "us-east-2",
    "us-west-1",
    "us-west-2",
    "us-gov-east-1",
    "us-gov-west-1",
    "ca-central-1",
    "ca-west-1",
    "mx-central-1",
    "sa-east-1",
    "eu-central-1",
    "eu-central-2",
    "eu-north-1",
    "eu-south-1",
    "eu-south-2",
    "eu-west-1",
    "eu-west-2",
    "eu-west-3",
    "ap-east-1",
    "ap-east-2",
    "ap-northeast-1",
    "ap-northeast-2",
    "ap-northeast-3",
    "ap-south-1",
    "ap-south-2",
    "ap-southeast-1",
    "ap-southeast-2",
    "ap-southeast-3",
    "ap-southeast-4",
    "ap-southeast-5",
    "ap-southeast-7",
    "me-central-1",
    "me-south-1",
    "il-central-1",
    "af-south-1",
]

/** The AWS regions; a saved region that is not in the list stays a choice. */
export const AwsRegionSelect = ({
    id,
    value,
    saved,
    disabled,
    onChange,
}: {
    /** From `Field`. */
    id?: string
    value: string
    /** The region the connection was opened with. */
    saved: string
    disabled: boolean
    onChange: (next: string) => void
}) => (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id}>
            <SelectValue />
        </SelectTrigger>
        <SelectContent>
            {(saved && !AWS_REGIONS.includes(saved) ? [saved, ...AWS_REGIONS] : AWS_REGIONS).map(
                (region) => (
                    <SelectItem key={region} value={region}>
                        {region}
                    </SelectItem>
                ),
            )}
        </SelectContent>
    </Select>
)
