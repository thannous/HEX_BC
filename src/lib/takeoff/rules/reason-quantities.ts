export function metres(value: number) {
  return `${value.toFixed(2).replace(".", ",")} m`;
}

export function squareMetres(value: number) {
  return `${value.toFixed(2).replace(".", ",")} m²`;
}

export function percent(value: number) {
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1).replace(".", ",")} %`;
}
