import { type FormEvent, useState } from "react";
import { type Tool, type ToolParam, firstValueOf, paramProblem, toolParamsOf } from "@beluga/workspaces/toolbox.js";
import { TextInput } from "../../components/FormSheet.js";
import { Icon } from "../../components/Icon.js";
import { Select } from "../../components/Select.js";
import { Button, Working } from "../../components/ui.js";
import t from "./home-toolbox.module.css";

type ToolParamsPickerProps = {
  readonly tool: Tool;
  readonly hosts: readonly string[];
  readonly starting: boolean;
  readonly onRun: (values: Record<string, string>) => void;
  readonly onCancel: () => void;
};

const ParamControl = ({ param, hosts, value, onChange }: { readonly param: ToolParam; readonly hosts: readonly string[]; readonly value: string; readonly onChange: (value: string) => void }) => {
  if (param.kind === "host") return <Select className={t.hostSelect} value={value} options={hosts.map((h) => ({ value: h, label: h }))} onChange={onChange} label={param.name} />;
  if (param.kind === "select") return <Select className={t.hostSelect} value={value} options={(param.options ?? []).map((o) => ({ value: o, label: o }))} onChange={onChange} label={param.name} />;
  return <TextInput className={t.paramText} value={value} onChange={onChange} placeholder={param.name} aria-label={param.name} />;
};

/** A tool's params on its row before it runs: an SSH host, one of its options or free text each. Run stays off until each has a value. */
export const ToolParamsPicker = ({ tool, hosts, starting, onRun, onCancel }: ToolParamsPickerProps) => {
  const params = toolParamsOf(tool);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(params.map((p) => [p.name, firstValueOf(p, hosts)])));
  const problem = paramProblem(tool.command, tool.params, values);

  const handleChange = (name: string) => (value: string) => setValues((v) => ({ ...v, [name]: value }));

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!problem && !starting) onRun(values);
  };

  return (
    <form className={t.picker} onSubmit={handleSubmit} onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <Icon name="wrench" size={12} className={t.pickerIcon} />
      <span className={t.name}>{tool.name}</span>
      {params.map((p) => (
        <ParamControl key={p.name} param={p} hosts={hosts} value={values[p.name] ?? ""} onChange={handleChange(p.name)} />
      ))}
      <Button size="small" type="submit" disabled={starting || Boolean(problem)} title={problem}>
        {starting ? <Working /> : "Run"}
      </Button>
      <Button size="small" variant="quiet" type="button" onClick={onCancel}>Cancel</Button>
    </form>
  );
};
