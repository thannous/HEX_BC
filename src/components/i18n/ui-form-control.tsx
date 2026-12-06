"use client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { UiHost } from "./ui-copy";

const controls = { Button, Input, NativeSelect, Textarea };
/** Server components send a serializable control name. The implementation is resolved in this client module. */
export function UiFormControl({
  tag,
  fields,
  ...props
}: {
  tag: keyof typeof controls;
  fields: string[];
  [key: string]: unknown;
}) {
  return <UiHost tag={controls[tag]} fields={fields} {...props} />;
}
