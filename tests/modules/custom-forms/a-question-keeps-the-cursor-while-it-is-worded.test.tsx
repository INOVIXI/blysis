// @vitest-environment jsdom
/**
 * An operator can type a question's label from its first letter to its last.
 *
 * A question's card was keyed by the question's name, and the name is made
 * from the label. Each letter typed into the label was therefore a new card:
 * the box under the cursor was thrown away and drawn again, and the operator
 * had to click back into it after every keystroke.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// One function for every render: the screen loads again when its `t` changes.
vi.mock("next-intl", () => {
    const t = (key: string) => key;
    return { useTranslations: () => t };
});
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("lucide-react", () => {
    const Icon = () => null;
    return {
        ChevronDown: Icon, ChevronUp: Icon, Copy: Icon, Loader2: Icon, Plus: Icon, RotateCcw: Icon,
        X: Icon, Trash2: Icon, FileText: Icon, Link: Icon, Pencil: Icon,
    };
});
vi.mock("@/core/sdk", () => ({
    joinTranslations: (original: string) => original,
    splitTranslations: (value: unknown) => ({ original: String(value ?? ""), translations: {} }),
    writeError: async () => null,
}));
vi.mock("@/core/sdk/navigation", () => ({
    Link: ({ children, ...rest }: React.ComponentProps<"a">) => <a {...rest}>{children}</a>,
}));
vi.mock("@/core/sdk/admin", () => ({
    AdminPageHeader: () => null,
    RowActions: () => null,
}));
vi.mock("@/core/sdk/ui", () => ({
    Button: ({ children, ...rest }: React.ComponentProps<"button">) => <button {...rest}>{children}</button>,
    Card: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    CardContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Input: (props: React.ComponentProps<"input">) => <input {...props} />,
    Label: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
    LocalizedTextInput: ({ label, value, onChange }: { label: string; value: string; onChange: (next: string) => void }) => (
        <input aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
    ),
    NativeSelect: ({ children, ...rest }: React.ComponentProps<"select">) => <select {...rest}>{children}</select>,
    CheckboxField: () => null,
    buttonClassName: () => "button",
    useConfirm: () => ({ confirm: async () => true }),
    useLocalDateTime: () => () => "",
    useFormRoute: () => ({
        showForm: true,
        editingId: null,
        formHref: () => "?form=new",
        openForm: () => {},
        closeForm: () => {},
    }),
}));

const { default: FormsPage } = await import("@/modules/custom-forms/pages/admin/page");

beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ forms: [] }), { status: 200 })));
});

describe("the form builder", () => {
    it("keeps the label box an operator is typing in", async () => {
        render(<FormsPage />);
        const box = await waitFor(() => screen.getByLabelText("adm_fieldLabel"));
        box.focus();

        fireEvent.change(box, { target: { value: "Your age" } });

        const after = screen.getByLabelText("adm_fieldLabel") as HTMLInputElement;
        expect(after.value).toBe("Your age");
        // The same element, not one that looks the same: a box that was
        // replaced is a box the cursor is no longer in.
        expect(after).toBe(box);
        expect(document.activeElement).toBe(box);
        // The name still follows the label; only the card's key stopped.
        expect(screen.getByText("adm_storedAs")).toBeTruthy();
    });

    it("gives two questions cards of their own", async () => {
        render(<FormsPage />);
        await waitFor(() => screen.getByLabelText("adm_fieldLabel"));
        fireEvent.click(screen.getByText("adm_addField"));

        const boxes = screen.getAllByLabelText("adm_fieldLabel");
        expect(boxes).toHaveLength(2);
        fireEvent.change(boxes[1], { target: { value: "Name" } });

        const after = screen.getAllByLabelText("adm_fieldLabel");
        expect(after[0]).toBe(boxes[0]);
        expect(after[1]).toBe(boxes[1]);
    });
});
