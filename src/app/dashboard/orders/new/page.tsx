import { loadTemplates } from "../templates/load";
import NewOrderForm from "./NewOrderForm";

export default async function NewOrderPage() {
  const library = await loadTemplates().catch(() => null);
  return <NewOrderForm library={library} />;
}
