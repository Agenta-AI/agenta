import {IconProps} from "./types"

const Mistral = ({...props}: IconProps) => {
    return (
        <svg
            width="100%"
            height="100%"
            // The marks sit up and left in the drawing: moved to the middle.
            viewBox="-0.43 -0.37 32 32"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            {...props}
        >
            <path d="M9.75188 6H5.87582V9.85033H9.75188V6Z" fill="#FFD800" />
            <path d="M25.2579 6H21.3819V9.85033H25.2579V6Z" fill="#FFD800" />
            <path d="M13.6279 9.84985H5.87582V13.7002H13.6279V9.84985Z" fill="#FFAF00" />
            <path d="M25.2581 9.84985H17.5061V13.7002H25.2581V9.84985Z" fill="#FFAF00" />
            <path d="M25.2583 13.7H5.87582V17.55H25.2583V13.7Z" fill="#FF8205" />
            <path d="M9.75188 17.5511H5.87582V21.4015H9.75188V17.5511Z" fill="#FA500F" />
            <path d="M17.505 17.5511H13.6289V21.4015H17.505V17.5511Z" fill="#FA500F" />
            <path d="M25.2579 17.5511H21.3819V21.4015H25.2579V17.5511Z" fill="#FA500F" />
            <path d="M13.6305 21.4038H2V25.2541H13.6305V21.4038Z" fill="#E10500" />
            <path d="M29.1365 21.4038H17.5061V25.2541H29.1365V21.4038Z" fill="#E10500" />
        </svg>
    )
}

export default Mistral
