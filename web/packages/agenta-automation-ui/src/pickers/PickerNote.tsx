/** What a picker says in place of its list: a title and one line, with no icon. */
export const PickerNote = ({title, children}: {title: string; children?: string}) => (
    <div role="status" className="flex flex-col items-center gap-1 px-10 py-3 text-center">
        <span className="max-w-full break-words text-body font-medium leading-5 text-foreground">
            {title}
        </span>
        {children ? <span className="text-body-sm text-muted-foreground">{children}</span> : null}
    </div>
)
