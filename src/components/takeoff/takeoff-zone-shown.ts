"use client";

import { createContext } from "react";

/**
 * Whether the page already shows the takeoff's zone of the affaire beside this content: the zone then holds the request's
 * gesture (« Reprendre », « Prendre en charge »), which is not offered a second time under the reading.
 */
export const TakeoffZoneShown = createContext(false);
