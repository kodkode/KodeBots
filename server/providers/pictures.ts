// Pictures in a conversation's history, as it is sent to a model. The stored history is never changed (it is
// replayed as it was written); these only decide what one request carries.
//  - Old pictures drop out. Every request re-sends the whole conversation, and services cap how many pictures one
//    may hold (Claude also refuses any over 2000 pixels once there are more than twenty). A Bot that looks at
//    web pages or is sent photos every day would reach that and then fail on every message.
//  - A model that takes no pictures gets none: see `blind` in the adapters.

/** Put where a picture was, once it is too far back to be sent again. */
export const GONE = "[A picture was here. It is too far back in the conversation to be shown again; if it is needed, look at the file again with view_image.]";
/** Put where a picture was, for a model that could not be shown it. */
export const UNSEEN = "[A picture was here. This model could not be shown it.]";

/** The most pictures one request carries. */
export const MOST_PICTURES = 20;
/** Of `n` pictures, how many of the oldest are left out. It moves ten at a time, not with every new picture,
 *  so the start of the conversation stays the same from one request to the next and the prompt cache holds. */
export const leftOut = (n: number) => (n <= MOST_PICTURES ? 0 : Math.floor((n - MOST_PICTURES / 2 - 1) / 10) * 10);

/** True for an answer from a service that may mean "this request's pictures were not accepted". */
export const maybePictures = (status: number | undefined) => status === 400 || status === 404 || status === 413 || status === 415 || status === 422;

export const BLIND_NOTE = "This model could not be shown the pictures in this conversation, so it answered without seeing them. To have pictures looked at, choose a model that can see them under Details.";
