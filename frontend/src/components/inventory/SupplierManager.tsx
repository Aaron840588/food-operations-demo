"use client";

import React, { useMemo, useState } from "react";
import { Mail, MapPin, Pencil, Phone, Plus, Trash2, Truck, User } from "lucide-react";
import { api, type RawIngredientOut, type SupplierCreate, type SupplierOut } from "@/lib/api";
import { getErrorMessage } from "@/lib/errors";
import { Button } from "@/components/ui/Button";
import { ConfirmationModal, Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

interface SupplierManagerProps {
  suppliers: SupplierOut[];
  ingredients: RawIngredientOut[];
  onRefresh: () => void;
}

interface SupplierForm {
  id: number | null;
  name: string;
  contact: string;
  phone: string;
  email: string;
  address: string;
}

const EMPTY_FORM: SupplierForm = { id: null, name: "", contact: "", phone: "", email: "", address: "" };

const contactOf = (supplier: SupplierOut) => supplier.contact_person || supplier.contact_name || "";

const blankToNull = (value: string) => (value.trim() === "" ? null : value.trim());

export default function SupplierManager({ suppliers, ingredients, onRefresh }: SupplierManagerProps) {
  const { showToast } = useToast();
  const [form, setForm] = useState<SupplierForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<SupplierOut | null>(null);
  const [deleting, setDeleting] = useState(false);

  const linkedCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const ingredient of ingredients) {
      const id = ingredient.supplier_id ?? ingredient.supplier?.id;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [ingredients]);

  const sortedSuppliers = useMemo(
    () => [...suppliers].sort((left, right) => left.name.localeCompare(right.name)),
    [suppliers],
  );

  const openEdit = (supplier: SupplierOut) => {
    setFormError(null);
    setForm({
      id: supplier.id,
      name: supplier.name,
      contact: contactOf(supplier),
      phone: supplier.phone ?? "",
      email: supplier.email ?? "",
      address: supplier.address ?? "",
    });
  };

  const handleSave = async () => {
    if (!form) return;
    const name = form.name.trim();
    if (!name) {
      setFormError("Enter the supplier's name.");
      return;
    }
    const email = form.email.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFormError("Enter a valid email address, or leave it blank.");
      return;
    }
    const contact = blankToNull(form.contact);
    // The API has used both field names; send both so either backend shape stores the contact.
    const payload: SupplierCreate = {
      name,
      contact_person: contact,
      contact_name: contact,
      phone: blankToNull(form.phone),
      email: blankToNull(email),
      address: blankToNull(form.address),
    };
    setSaving(true);
    setFormError(null);
    try {
      if (form.id === null) {
        await api.createSupplier(payload);
        showToast(`${name} added to suppliers.`, "success");
      } else {
        await api.updateSupplier(form.id, payload);
        showToast(`${name} updated.`, "success");
      }
      setForm(null);
      onRefresh();
    } catch (err) {
      setFormError(`Could not save the supplier: ${getErrorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await api.deleteSupplier(pendingDelete.id);
      showToast(`${pendingDelete.name} removed.`, "success");
      setPendingDelete(null);
      onRefresh();
    } catch (err) {
      showToast(`Could not remove ${pendingDelete.name}: ${getErrorMessage(err)}`, "error");
    } finally {
      setDeleting(false);
    }
  };

  const field = (
    key: keyof Omit<SupplierForm, "id">,
    label: string,
    options: { type?: string; inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"]; autoComplete?: string; required?: boolean } = {},
  ) => (
    <div>
      <label htmlFor={`supplier-${key}`} className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500">
        {label}
        {options.required && <span className="text-rose-700"> *</span>}
      </label>
      <input
        id={`supplier-${key}`}
        type={options.type ?? "text"}
        inputMode={options.inputMode}
        autoComplete={options.autoComplete ?? "off"}
        value={form?.[key] ?? ""}
        onChange={(event) => setForm((previous) => (previous ? { ...previous, [key]: event.target.value } : previous))}
        className="h-12 w-full text-base font-bold text-slate-800"
      />
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <h3 className="font-heading text-lg font-black text-slate-900">Suppliers</h3>
          <p className="mt-0.5 text-sm text-slate-500">
            Vendors you buy ingredients from. Link an ingredient to a supplier from its edit screen on the Stock tab.
          </p>
        </div>
        <Button
          variant="primary"
          className="min-h-11 w-full sm:w-auto"
          leftIcon={<Plus size={16} />}
          onClick={() => {
            setFormError(null);
            setForm({ ...EMPTY_FORM });
          }}
        >
          Add Supplier
        </Button>
      </div>

      {sortedSuppliers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/70 p-10 text-center">
          <Truck className="mx-auto mb-3 text-slate-500" size={40} />
          <p className="font-bold text-slate-700">No suppliers yet</p>
          <p className="mt-1 text-sm text-slate-500">Add your first vendor so ingredients can be linked to where you buy them.</p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {sortedSuppliers.map((supplier) => {
            const linked = linkedCounts.get(supplier.id) ?? 0;
            const contact = contactOf(supplier);
            return (
              <li key={supplier.id} className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-heading text-base font-black text-slate-900">{supplier.name}</p>
                    <p className="text-xs font-bold text-slate-500">
                      {linked === 0 ? "No linked ingredients" : `${linked} linked ${linked === 1 ? "ingredient" : "ingredients"}`}
                    </p>
                  </div>
                </div>
                <dl className="space-y-1.5 text-sm text-slate-600">
                  <div className="flex items-center gap-2">
                    <User size={14} className="shrink-0 text-slate-500" aria-hidden />
                    <dt className="sr-only">Contact person</dt>
                    <dd className="truncate">{contact || <span className="text-slate-500">No contact person</span>}</dd>
                  </div>
                  <div className="flex items-center gap-2">
                    <Phone size={14} className="shrink-0 text-slate-500" aria-hidden />
                    <dt className="sr-only">Phone</dt>
                    <dd className="truncate">
                      {supplier.phone ? (
                        <a href={`tel:${supplier.phone}`} className="font-semibold text-primary underline-offset-2 hover:underline">
                          {supplier.phone}
                        </a>
                      ) : (
                        <span className="text-slate-500">No phone</span>
                      )}
                    </dd>
                  </div>
                  <div className="flex items-center gap-2">
                    <Mail size={14} className="shrink-0 text-slate-500" aria-hidden />
                    <dt className="sr-only">Email</dt>
                    <dd className="truncate">
                      {supplier.email ? (
                        <a href={`mailto:${supplier.email}`} className="font-semibold text-primary underline-offset-2 hover:underline">
                          {supplier.email}
                        </a>
                      ) : (
                        <span className="text-slate-500">No email</span>
                      )}
                    </dd>
                  </div>
                  {supplier.address && (
                    <div className="flex items-start gap-2">
                      <MapPin size={14} className="mt-0.5 shrink-0 text-slate-500" aria-hidden />
                      <dt className="sr-only">Address</dt>
                      <dd>{supplier.address}</dd>
                    </div>
                  )}
                </dl>
                <div className="mt-auto grid grid-cols-2 gap-2 border-t border-slate-100 pt-3">
                  <Button variant="outline" size="sm" className="min-h-11 bg-white" leftIcon={<Pencil size={14} />} onClick={() => openEdit(supplier)}>
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11 border-rose-200 bg-white text-rose-700 hover:bg-rose-50"
                    leftIcon={<Trash2 size={14} />}
                    onClick={() => setPendingDelete(supplier)}
                  >
                    Remove
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {form && (
        <Modal isOpen={!!form} onClose={() => (saving ? undefined : setForm(null))} title={form.id === null ? "Add Supplier" : "Edit Supplier"} size="md">
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
          >
            {field("name", "Supplier name", { required: true, autoComplete: "organization" })}
            {field("contact", "Contact person", { autoComplete: "name" })}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {field("phone", "Phone", { type: "tel", inputMode: "tel", autoComplete: "tel" })}
              {field("email", "Email", { type: "email", inputMode: "email", autoComplete: "email" })}
            </div>
            {field("address", "Address", { autoComplete: "street-address" })}
            {formError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">
                {formError}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2.5 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" size="lg" className="h-12 w-full sm:w-auto" onClick={() => setForm(null)} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="lg" className="h-12 w-full sm:w-auto" isLoading={saving}>
                {form.id === null ? "Add Supplier" : "Save Changes"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      <ConfirmationModal
        isOpen={!!pendingDelete}
        onClose={() => (deleting ? undefined : setPendingDelete(null))}
        onConfirm={() => void handleDelete()}
        title="Remove supplier?"
        message={
          pendingDelete
            ? (linkedCounts.get(pendingDelete.id) ?? 0) > 0
              ? `${pendingDelete.name} is linked to ${linkedCounts.get(pendingDelete.id)} ingredient(s). Those ingredients will show no supplier until you link them to another vendor.`
              : `${pendingDelete.name} will be removed from your supplier list.`
            : ""
        }
        confirmLabel="Remove Supplier"
        type="danger"
        isLoading={deleting}
      />
    </div>
  );
}
