# Read one saved plan, ignoring computed refresh differences.
if length != 1 then error("Expected one plan") else .[0] end
| if (.errored == false and .format_version == "1.2" and
      (.planned_values | type == "object") and
      ((has("complete") | not) or .complete == true) and
      ((.deferred_changes // []) == []) and
      ((.resource_changes // []) | type == "array"))
  then . else error("Invalid or incomplete plan") end
| [.resource_changes[]?
   | {address, actions: .change.actions}
     + (if .change.importing then {import: true} else {} end)
     + (if .previous_address then {move: true} else {} end)
   | if (.address | type == "string" and length > 0) and
        (.actions | IN(["no-op"], ["read"], ["create"], ["update"],
                       ["delete"], ["forget"], ["delete","create"], ["create","delete"]))
     then . else error("Unsupported operation") end
   | select(.actions != ["no-op"] or .import or .move)] as $changes
| [$changes[] | select(.actions != ["read"])] as $writes
| {changes: $changes, allowed:
    (if $mode == "preview" then true
     elif $mode == "push" or ($mode == "workflow_dispatch" and $operation == "reconcile" and $address == "")
     then all($writes[]; .actions | IN(["create"], ["update"], ["no-op"]))
     elif $mode == "workflow_dispatch" then
       all($changes[]; (.import or .move) | not) and ($writes | length == 1) and $writes[0].address == $address and
       (if $operation == "replace" then ($writes[0].actions | IN(["delete","create"], ["create","delete"]))
        elif ($operation | IN("delete", "forget")) then $writes[0].actions == [$operation]
        else false end)
     else false end)}
