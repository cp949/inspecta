import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import Home from "./page";

describe("Home", () => {
  it("Workspace 섹션에 theme/copy/change handling(onChange) 사용 snippet이 표시된다", () => {
    render(<Home />);

    expect(screen.getByText("theme")).toBeInTheDocument();
    expect(screen.getByText("onChange")).toBeInTheDocument();
    expect(screen.getByText("copy")).toBeInTheDocument();
  });

  it("Adapters 섹션에 adapters prop 사용 snippet이 표시된다", () => {
    render(<Home />);
    fireEvent.click(screen.getByLabelText("Adapters"));

    expect(screen.getByText("adapters")).toBeInTheDocument();
  });

  it("초기 화면은 하나의 대표 workspace로 expand, edit, copy, theme 컨트롤을 모두 노출한다", () => {
    render(<Home />);

    expect(screen.getByLabelText("Theme")).toBeInTheDocument();
    expect(screen.getByLabelText("Transaction")).toBeInTheDocument();
    expect(screen.getByLabelText("Collapse")).toBeInTheDocument();
    expect(
      screen.getByText("Select a node to copy its value."),
    ).toBeInTheDocument();
  });

  it("초기 화면에는 advanced scenario(adapters/search/style/virtualization)가 mount되지 않는다", () => {
    render(<Home />);

    expect(screen.queryByText("No selection yet")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("JSON search")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Accent")).not.toBeInTheDocument();
    expect(screen.queryByText(/100,000 rows/)).not.toBeInTheDocument();
  });

  it("EXAMPLES 섹션의 Basic 탭은 value prop만 사용하는 최소 코드를 보여준다", () => {
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "Basic example" }));

    expect(
      screen.getByRole("treeitem", { name: /name String ohlab/ }),
    ).toBeInTheDocument();
    expect(screen.getByText(/<Inspecta value={value} \/>/)).toBeInTheDocument();
  });

  it("EXAMPLES 섹션의 Editing 탭은 onChange controlled로 값을 편집하면 tree에 반영된다", () => {
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "Editing example" }));

    fireEvent.click(
      screen.getByRole("button", { name: /Edit message value/ }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: /message value/ }), {
      target: { value: "hello inspecta" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Apply edit/ }));

    expect(
      screen.getByRole("treeitem", { name: /message String hello inspecta/ }),
    ).toBeInTheDocument();
  });

  it("EXAMPLES 섹션의 Adapters 탭은 adapters prop만 사용하는 최소 코드를 보여준다", () => {
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "Adapters example" }));

    expect(screen.getByText(/KRW 1200/)).toBeInTheDocument();
    expect(
      screen.getByText(/adapters={demoAdapters}/),
    ).toBeInTheDocument();
  });

  it("EXAMPLES 섹션의 Virtualization 탭은 virtualization 옵션만 사용하는 최소 코드를 보여준다", () => {
    render(<Home />);
    fireEvent.click(
      screen.getByRole("button", { name: "Virtualization example" }),
    );

    expect(
      screen.getByText(/virtualization={{ height: 320 }}/),
    ).toBeInTheDocument();
  });

  it("ADVANCED 섹션의 AST Explorer 탭은 기본 소스를 파싱해 실제 acorn 노드 타입으로 트리를 보여준다", () => {
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "AST Explorer" }));

    expect(
      screen.getByRole("treeitem", { name: /name String greet/ }),
    ).toBeInTheDocument();
  });

  it("ADVANCED 섹션의 AST Explorer 탭은 트리 노드를 strict JSON으로 복사할 수 있다", () => {
    document.execCommand = vi.fn(() => true);
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "AST Explorer" }));

    fireEvent.click(screen.getByRole("button", { name: /Copy root/ }));

    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(screen.queryByText(/not strict JSON/)).not.toBeInTheDocument();
  });

  it("ADVANCED 섹션의 AST Explorer 탭은 문법 오류 입력 시 에러 메시지를 보여주고 이전 AST를 유지한다", () => {
    render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: "AST Explorer" }));

    fireEvent.change(screen.getByLabelText("JS source"), {
      target: { value: "const = ;" },
    });

    expect(screen.getByText(/Parse error/)).toBeInTheDocument();
    expect(
      screen.getByRole("treeitem", { name: /name String greet/ }),
    ).toBeInTheDocument();
  });
});
