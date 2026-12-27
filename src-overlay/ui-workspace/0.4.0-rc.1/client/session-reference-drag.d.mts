export const SESSION_REFERENCE_MIME: string
export function isSessionReferenceDrag(transfer: DataTransfer | null | undefined): boolean
export function readSessionReferenceDrag(transfer: DataTransfer | null | undefined): {version: 1; sessionId: string} | null
export function writeSessionReferenceDrag(transfer: DataTransfer | null | undefined, sessionId: string, canMove?: boolean): boolean
export function matchesSessionReferenceMove(transfer: DataTransfer | null | undefined, activeId: string | null | undefined, permitted?: boolean): boolean
