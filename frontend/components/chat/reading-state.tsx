import { createContext, useContext, useState } from "react";
import type { ReadingState } from "../../lib/chat";
export const ReadingContext = createContext<ReadingState | undefined>(
  undefined,
);
export function useDisclosure(
  key: string,
): [boolean, (value: boolean) => void] {
  const reading = useContext(ReadingContext);
  const [local, setLocal] = useState(false);
  return [
    reading?.expanded[key] ?? local,
    (value) => {
      if (reading) reading.expanded[key] = value;
      setLocal(value);
    },
  ];
}
