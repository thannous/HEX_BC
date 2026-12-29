import { printedDimensions, type PrintedDimensionInput } from "@/lib/takeoff/plan-traces/printed-dimensions";

self.onmessage = (event: MessageEvent<PrintedDimensionInput>) => {
  self.postMessage(printedDimensions(event.data));
};
