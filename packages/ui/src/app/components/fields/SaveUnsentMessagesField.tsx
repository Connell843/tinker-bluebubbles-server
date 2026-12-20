import React from 'react';
import {
    FormControl,
    FormHelperText,
    Checkbox,
    Text
} from '@chakra-ui/react';
import { useAppSelector } from '../../hooks';
import { onCheckboxToggle } from '../../actions/ConfigActions';

export interface SaveUnsentMessagesFieldProps {
    helpText?: string;
}

export const SaveUnsentMessagesField = ({ helpText }: SaveUnsentMessagesFieldProps): JSX.Element => {
    const saveUnsent: boolean = (useAppSelector(state => state.config.save_unsent_messages) ?? true);
    const days = Number(useAppSelector(state => state.config.saved_unsent_days) ?? 30);

    return (
        <FormControl>
            <Checkbox id='save_unsent_messages' isChecked={saveUnsent} onChange={onCheckboxToggle}>
                Keep Copies of Unsent Messages
            </Checkbox>
            <FormHelperText>
                {helpText ?? (
                    <Text>
                        When enabled, the server keeps a copy of each message as it arrives, including its photos and
                        other attachments (up to 500 MB each), so a message that is later unsent can still be sent to
                        your devices, even ones that were offline when it arrived. Attachments are kept as clones,
                        which take no extra disk space until Messages deletes the original. Copies of messages that
                        aren't unsent are deleted after a day; copies of unsent messages are kept for {days} days.
                        Turning this off deletes every copy. Requires macOS Ventura or newer.
                    </Text>
                )}
            </FormHelperText>
        </FormControl>
    );
};
