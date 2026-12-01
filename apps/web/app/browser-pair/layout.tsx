import type * as React from "react";

import { ClientMessagesProvider } from "../_components/client-messages-provider";

export default function BrowserPairLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ClientMessagesProvider area="browserPair">
      {children}
    </ClientMessagesProvider>
  );
}
