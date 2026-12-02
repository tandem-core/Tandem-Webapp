"use client";

import { useId, useRef, useState } from "react";
import { getFamilyMembers, type FamilyMember } from "@/lib/family-members-store";
import { removeMemberVisitAccess, sharedVisitMemberIds, shareVisitWithMembers } from "@/lib/family-sharing";
import styles from "./share-visit.module.css";

export default function ShareVisit({ title, visitId }: { title: string; summary?: string; visitId: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [shared, setShared] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const sourceId = visitId.startsWith("visit-") ? visitId.slice(6) : visitId;

  function open() {
    setMembers(getFamilyMembers());
    setShared(sharedVisitMemberIds(sourceId));
    setSelected([]);
    setStatus("");
    setError("");
    dialog.current?.showModal();
  }

  function share() {
    try {
      shareVisitWithMembers(sourceId, selected);
      const names = members.filter((member) => selected.includes(member.id)).map((member) => member.name).join(", ");
      setShared(sharedVisitMemberIds(sourceId));
      setSelected([]);
      setError("");
      setStatus(`Visit shared with ${names}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to share this visit. Please try again.");
    }
  }

  function removeAccess(member: FamilyMember) {
    try {
      removeMemberVisitAccess(sourceId, member.id);
      setShared(sharedVisitMemberIds(sourceId));
      setError("");
      setStatus(`Access removed for ${member.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to remove access. Please try again.");
    }
  }

  return (
    <section className={styles.section} aria-label={`Share ${title} with my family`}>
      <span>Share with my family</span>
      <button className={styles.send} onClick={open} aria-label={`Share this visit: ${title}`} title="Share this visit">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z" /><path d="m22 2-11 11" /></svg>
      </button>
      <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId}>
        <div className={styles.header}>
          <button className={styles.close} onClick={() => dialog.current?.close()} aria-label="Close sharing">×</button>
          <h2 id={titleId}>Share with my family</h2>
        </div>
        <h3>{title}</h3>
        {!members.length ? <p>No family members listed. Add someone in Settings first.</p> : <>
          <p>Choose who can view this visit and its files.</p>
          <ul className={styles.members}>
            {members.map((member) => {
              const alreadyShared = shared.includes(member.id);
              return <li className={styles.member} key={member.id}>
                <label className={styles.recipient}>
                  <input type="checkbox" checked={alreadyShared || selected.includes(member.id)} disabled={alreadyShared} onChange={(event) => setSelected((current) => event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id))} />
                  <span><strong>{member.name}</strong><span className={styles.relationship}>{member.relationship}{alreadyShared ? " · Shared" : ""}</span></span>
                </label>
                {alreadyShared && <button className={styles.remove} onClick={() => removeAccess(member)} aria-label={`Remove access for ${member.name}`}>Remove access</button>}
              </li>;
            })}
          </ul>
          <div className={styles.actions}><button className={styles.shareButton} disabled={!selected.length || !sourceId} onClick={share}>Share visit</button></div>
        </>}
        {error && <p role="alert">{error}</p>}
        <p className={styles.status} role="status">{status}</p>
      </dialog>
    </section>
  );
}
