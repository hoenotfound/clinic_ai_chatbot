"use strict";

// All portal uploads are one file with flat form fields; template variables
// arrive as JSON text. Preserve each route's existing file-size allowance.
function singleFileMultipartLimits(fileSize) {
  return {
    fileSize,
    files: 1,
    fields: 10,
    parts: 12,
    fieldNestingDepth: 0,
    fieldArrayIndexLimit: 0,
  };
}

module.exports = { singleFileMultipartLimits };
