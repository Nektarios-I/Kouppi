import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import CreateRoomDialog from "@/components/CreateRoomDialog";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

describe("Create room dialog", () => {
  it("offers at most 8 players", () => {
    render(<CreateRoomDialog open onClose={() => {}} />);
    const input = screen.getAllByRole("spinbutton")[0] as HTMLInputElement;
    expect(input.max).toBe("8");
    fireEvent.change(input, { target: { value: "20" } });
    expect(input.value).toBe("8");
  });
});
