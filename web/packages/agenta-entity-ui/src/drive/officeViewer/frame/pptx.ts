import {PptxViewer, RECOMMENDED_ZIP_LIMITS} from "@aiden0z/pptx-renderer"

import {runViewer} from "./runtime"

const style = document.createElement("style")
style.textContent =
    "body{display:flex;box-sizing:border-box;padding:16px}" +
    "#root{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;justify-content:center}"
document.head.appendChild(style)

let viewer: PptxViewer | null = null

runViewer({
    kind: "presentation",
    render: async (bytes, root) => {
        viewer = await PptxViewer.open(bytes, root, {
            renderMode: "slide",
            externalMedia: "block",
            fitMode: "contain",
            zipLimits: RECOMMENDED_ZIP_LIMITS,
            pdfjs: false,
            onSlideChange: (index) => window.parent.postMessage({type: "slide", index}, "*"),
        })
        // A ZIP with no slides (a renamed archive) is not a presentation.
        if (!viewer.slideCount) throw new Error("no slides")
        return {slideCount: viewer.slideCount}
    },
    goto: (index) => {
        if (viewer && index < viewer.slideCount) void viewer.goToSlide(index)
    },
})
