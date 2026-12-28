import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ModalOverlay from "@/components/game/ModalOverlay";

function Example({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      {open && (
        <ModalOverlay label="Example" onClose={() => { onClose(); setOpen(false); }}>
          <button>First</button>
          <input aria-label="Text" value={text} onChange={(e) => setText(e.target.value)} />
        </ModalOverlay>
      )}
    </>
  );
}

describe("ModalOverlay", () => {
  it("does not move the focus while you type", () => {
    render(<Example onClose={() => {}} />);
    fireEvent.click(screen.getByText("Open"));
    expect(screen.getByRole("dialog", { name: "Example" })).toBeVisible();
    const input = screen.getByLabelText("Text");
    input.focus();
    fireEvent.change(input, { target: { value: "a" } });
    expect(input).toHaveFocus();
  });

  it("closes with Escape and gives the focus back", () => {
    const onClose = vi.fn();
    render(<Example onClose={onClose} />);
    screen.getByText("Open").focus();
    fireEvent.click(screen.getByText("Open"));
    expect(screen.getByText("First")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.getByText("Open")).toHaveFocus();
  });
});
