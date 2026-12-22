import { ArrowRight, Download, Upload, LockKeyhole, Plus } from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import UserIdentityDisplay from "@/components/UserIdentityDisplay";

const actions = [
  { href: "/send", title: "Send files", description: "Choose files and share a transfer code.", Icon: Upload },
  { href: "/receive", title: "Receive files", description: "Enter a six-digit code or scan a QR code.", Icon: Download },
];

const encryptionSteps = [
  ["Connect the devices", "The six-digit code helps the browsers find each other. Each browser creates a public key and a private key. They exchange public keys through the server and keep their private keys on the device."],
  ["Create a shared key", "Each browser combines its private key with the other browser’s public key. Both get the same secret key without sending it over the network."],
  ["Send the file in pieces", "Your browser encrypts each piece before sending it. The receiving browser uses the shared key to check that each piece arrived unchanged, decrypt it and rebuild the file."],
];

const questions = [
  ["How do I transfer a file?", "Open FluxDrop on both devices. Select Send files on one and Receive files on the other. Share the code with the recipient and keep both tabs open until the transfer finishes."],
  ["Where are my files stored?", "Files travel between browsers over an encrypted connection. FluxDrop doesn’t store a copy."],
  ["Which devices can I use?", "Use a modern browser on your phone, tablet or computer. Transfer speed depends on both devices’ network connections."],
];

export default function HomePage() {
  return (
    <>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-8">
          <div className="flex items-center gap-2 text-xl font-bold tracking-tight">
            <Image src="/logo.png" alt="" width={34} height={34} className="rounded-xl" />
            FluxDrop
          </div>
          <div className="min-w-0 max-w-[52%]"><UserIdentityDisplay /></div>
        </div>
      </header>
      <main id="main-content" className="mx-auto max-w-4xl px-5 py-12 sm:px-8 sm:py-20">
        <h1 className="text-center text-4xl font-semibold tracking-[-0.05em] sm:text-6xl">
          Share files <span className="text-blue-700">directly.</span>
        </h1>
        <p className="mt-4 text-center text-slate-600 sm:text-lg">
          Transfer between devices without an account or app.
        </p>
        <nav aria-label="File transfer" className="mt-10 grid gap-5 sm:grid-cols-2">
          {actions.map(({ href, title, description, Icon }) => (
            <Link key={href} href={href}
              className="group relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition hover:border-blue-400 hover:shadow-md sm:p-8">
              <div aria-hidden className="transfer-art">
                <Icon size={28} strokeWidth={2} />
              </div>
              <div className="mt-6 flex items-center justify-between text-2xl font-semibold tracking-tight">
                {title}
                <ArrowRight aria-hidden className="text-blue-700 transition-transform group-hover:translate-x-1" />
              </div>
              <p className="mt-2 text-sm leading-6 text-slate-600">{description}</p>
            </Link>
          ))}
        </nav>
        <section aria-labelledby="encryption" className="mx-auto mt-12 max-w-2xl">
          <h2 id="encryption" className="flex items-center gap-3 text-xl font-semibold tracking-tight">
            <LockKeyhole size={21} aria-hidden className="shrink-0 text-blue-700" />
            How end-to-end encryption works
          </h2>
          <ol className="my-6 space-y-5">
            {encryptionSteps.map(([title, description], index) => (
              <li key={title} className="flex gap-3">
                <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-blue-100 text-sm font-semibold text-blue-800">
                  {index + 1}
                </span>
                <div>
                  <h3 className="font-semibold leading-7">{title}</h3>
                  <p className="mt-1 text-sm leading-6 text-slate-600">{description}</p>
                </div>
              </li>
            ))}
          </ol>
          <details className="group rounded-xl border border-slate-200 bg-white px-5">
            <summary className="flex cursor-pointer items-center justify-between py-4 text-sm font-medium">
              For developers
              <Plus aria-hidden size={18} className="text-slate-500 group-open:rotate-45" />
            </summary>
            <p className="pb-4 text-sm leading-6 text-slate-600">
              FluxDrop uses the browser’s Web Crypto API. ECDH on P-256 derives the shared key.
              AES-256-GCM encrypts and authenticates each chunk with a fresh random 12-byte
              initialization vector (IV). WebRTC carries the encrypted chunks between browsers.
              The public key exchange relies on the signaling server to relay keys correctly.
            </p>
          </details>
        </section>
        <section className="mx-auto mt-12 max-w-2xl">
          <h2 className="mb-3 text-xl font-semibold tracking-tight">Common questions</h2>
          {questions.map(([question, answer]) => (
            <details key={question} className="group border-b border-slate-200">
              <summary className="flex cursor-pointer items-center justify-between gap-3 py-4 font-medium">
                {question}<Plus aria-hidden size={18} className="shrink-0 text-slate-500 group-open:rotate-45" />
              </summary>
              <p className="pb-5 leading-7 text-slate-600">{answer}</p>
            </details>
          ))}
        </section>
      </main>
    </>
  );
}
